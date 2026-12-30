/**
 * The error log as the flush writes it: one group per fingerprint, created on its first occurrence, whose count,
 * first and last seen, tenants and releases add up over flushes, and occurrences that keep the tenant and organization
 * they happened for. An occurrence of a failed run or a dead letter is written once, by one process, whatever the
 * number of passes and processes that read it.
 *
 * The tables are the console's own migration; the services and the writer are the real ones over TypeORM
 * repositories of the two tables. `@gauzy/core` is the kernel's CRUD base and the few parts the services use: its
 * barrel boots the whole application graph.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('../testing/job-services-core').jobServicesCore(),
	...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers')
}));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, EntitySchema } from 'typeorm';
import { AdminErrorKind, AdminErrorStatus } from '@gauzy/contracts';
import { CreateAdminJobsAndErrorsTables1791000029100 } from '../database/migrations/1791000029100-CreateAdminJobsAndErrorsTables';
import { AdminErrorGroupService } from './admin-error-group.service';
import { AdminErrorLogWriter } from './admin-error-log.writer';
import { AdminErrorOccurrenceService } from './admin-error-occurrence.service';
import { IAdminErrorOccurrenceColumns, IAdminErrorOccurrenceDraft } from './admin-errors.types';

const ACME = '11111111-1111-4111-8111-111111111111';
const GLOBEX = '22222222-2222-4222-8222-222222222222';
const ACME_ORGANIZATION = '33333333-3333-4333-8333-333333333333';
const GLOBEX_ORGANIZATION = '44444444-4444-4444-8444-444444444444';
const UNKNOWN_TENANT = '55555555-5555-4555-8555-555555555555';
const MARIE = '66666666-6666-4666-8666-666666666666';
const FAILED_RUN = '77777777-7777-4777-8777-777777777777';
const RUN_OCCURRENCE = '88888888-8888-4888-8888-888888888888';
const EARLIER_RUN = '99999999-9999-4999-8999-999999999999';
const EARLIER_OCCURRENCE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const SENDING_FAILED = 'a'.repeat(64);
const REPORT_FAILED = 'b'.repeat(64);
const BILLING_TIMED_OUT = 'c'.repeat(64);

/** A row as the tables hold it. */
type IStoredRow = Record<string, unknown> & { id: string };

/** The group columns as the services read and write them. */
const GROUPS = new EntitySchema<IStoredRow>({
	name: 'AdminErrorGroup',
	tableName: 'admin_error_group',
	columns: {
		id: { type: 'varchar', primary: true, generated: 'uuid' },
		tenantId: { type: 'varchar', nullable: true },
		organizationId: { type: 'varchar', nullable: true },
		fingerprint: { type: 'varchar' },
		kind: { type: 'varchar' },
		errorType: { type: 'varchar' },
		message: { type: 'varchar' },
		routeOrJob: { type: 'varchar', nullable: true },
		status: { type: 'varchar' },
		resolvedInRelease: { type: 'varchar', nullable: true },
		firstSeenAt: { type: 'datetime' },
		lastSeenAt: { type: 'datetime' },
		count: { type: 'integer' },
		tenantsAffected: { type: 'integer' },
		releases: { type: 'simple-json', nullable: true }
	}
});

/** The occurrence columns as the services read and write them. */
const OCCURRENCES = new EntitySchema<IStoredRow>({
	name: 'AdminErrorOccurrence',
	tableName: 'admin_error_occurrence',
	columns: {
		id: { type: 'varchar', primary: true, generated: 'uuid' },
		tenantId: { type: 'varchar', nullable: true },
		organizationId: { type: 'varchar', nullable: true },
		groupId: { type: 'varchar' },
		occurredAt: { type: 'datetime' },
		traceId: { type: 'varchar', nullable: true },
		userId: { type: 'varchar', nullable: true },
		httpStatus: { type: 'integer', nullable: true },
		method: { type: 'varchar', nullable: true },
		path: { type: 'varchar', nullable: true },
		recordType: { type: 'varchar', nullable: true },
		recordId: { type: 'varchar', nullable: true },
		jobExecutionId: { type: 'varchar', nullable: true },
		deadLetterId: { type: 'varchar', nullable: true },
		release: { type: 'varchar', nullable: true },
		stack: { type: 'varchar', nullable: true }
	}
});

function at(time: string): Date {
	return new Date(`2026-12-07T${time}:00.000Z`);
}

/** An HTTP error of the given group, for a tenant, at a time, on a release. */
function httpError(
	fingerprint: string,
	facts: Partial<IAdminErrorOccurrenceColumns> & Pick<IAdminErrorOccurrenceColumns, 'occurredAt'>
): IAdminErrorOccurrenceDraft {
	return {
		group: {
			fingerprint,
			kind: AdminErrorKind.HTTP,
			errorType: 'HttpException',
			message: 'Invoice {id} could not be sent to [REDACTED]',
			routeOrJob: 'POST /api/invoices/:id/send'
		},
		occurrence: {
			traceId: null,
			tenantId: ACME,
			organizationId: ACME_ORGANIZATION,
			userId: MARIE,
			httpStatus: 500,
			method: 'POST',
			path: '/api/invoices/:id/send',
			recordType: 'invoices',
			recordId: null,
			jobExecutionId: null,
			deadLetterId: null,
			release: '98.4.0',
			stack: 'HttpException: Invoice {id} could not be sent to [REDACTED]',
			...facts
		}
	};
}

/** A failed billing run, under the id its run gives it. */
function failedRun(occurrenceId = RUN_OCCURRENCE, runId = FAILED_RUN): IAdminErrorOccurrenceDraft {
	return {
		group: {
			fingerprint: BILLING_TIMED_OUT,
			kind: AdminErrorKind.JOB,
			errorType: 'Error',
			message: 'Scheduled job "{value}" timed out after {n}ms.',
			routeOrJob: 'subscription-billing'
		},
		occurrence: {
			id: occurrenceId,
			occurredAt: at('03:00'),
			traceId: null,
			tenantId: null,
			organizationId: null,
			userId: null,
			httpStatus: null,
			method: null,
			path: null,
			recordType: null,
			recordId: null,
			jobExecutionId: runId,
			deadLetterId: null,
			release: '98.4.0',
			stack: 'Error: Scheduled job "{value}" timed out after {n}ms.'
		}
	};
}

/** Holds each caller until the given number of callers arrived. */
function barrierOf(parties: number): () => Promise<void> {
	let arrived = 0;
	let releaseAll: () => void = () => undefined;
	const allArrived = new Promise<void>((resolve) => {
		releaseAll = resolve;
	});
	return async () => {
		arrived += 1;
		if (arrived === parties) {
			releaseAll();
		}
		await allArrived;
	};
}

// Every test creates a database file, runs the migration on it and opens it twice: on a build machine with a busy disk
// that takes longer than Jest's 5 seconds.
jest.setTimeout(60_000);

describe('AdminErrorLogWriter on the error tables', () => {
	let dbPath: string;
	let nodeA: DataSource;
	let nodeB: DataSource;

	const connect = async (): Promise<DataSource> => {
		const dataSource = new DataSource({
			type: 'better-sqlite3',
			database: dbPath,
			entities: [GROUPS, OCCURRENCES],
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		return dataSource;
	};

	const occurrencesOn = (dataSource: DataSource) =>
		new AdminErrorOccurrenceService(dataSource.getRepository(OCCURRENCES) as never, {} as never);

	const writerOn = (dataSource: DataSource, occurrences = occurrencesOn(dataSource)) =>
		new AdminErrorLogWriter(
			new AdminErrorGroupService(dataSource.getRepository(GROUPS) as never, {} as never),
			occurrences
		);

	/** A writer that, once it checked whether a tenant was reached, waits for the others to check too. */
	const writerCheckingWith = (dataSource: DataSource, checkedTogether: () => Promise<void>) => {
		const occurrences = occurrencesOn(dataSource);
		const tenantHasOccurrence = occurrences.tenantHasOccurrence.bind(occurrences);
		jest.spyOn(occurrences, 'tenantHasOccurrence').mockImplementation(async (groupId, tenantId) => {
			const seen = await tenantHasOccurrence(groupId, tenantId);
			await checkedTogether();
			return seen;
		});
		return writerOn(dataSource, occurrences);
	};

	const groupOf = async (fingerprint: string) => {
		const [group] = await nodeA.getRepository(GROUPS).find({ where: { fingerprint } });
		return group;
	};

	const occurrencesOf = async (fingerprint: string) => {
		const group = await groupOf(fingerprint);
		return nodeA.getRepository(OCCURRENCES).find({ where: { groupId: group.id }, order: { occurredAt: 'ASC' } });
	};

	beforeEach(async () => {
		dbPath = path.join(os.tmpdir(), `gauzy-admin-error-log-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		nodeA = await connect();
		await nodeA.query('CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)');
		await nodeA.query('CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)');
		await nodeA.query(`INSERT INTO "tenant" ("id") VALUES (?), (?)`, [ACME, GLOBEX]);
		await nodeA.query(`INSERT INTO "organization" ("id") VALUES (?), (?)`, [
			ACME_ORGANIZATION,
			GLOBEX_ORGANIZATION
		]);
		const queryRunner = nodeA.createQueryRunner();
		await new CreateAdminJobsAndErrorsTables1791000029100().up(queryRunner);
		await queryRunner.release();
		nodeB = await connect();
		jest.spyOn(console, 'error').mockImplementation(() => undefined);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await nodeA.destroy();
		await nodeB.destroy();
		fs.rmSync(dbPath, { force: true });
	});

	it('creates one group per fingerprint, and counts its occurrences, first and last seen, tenants and releases', async () => {
		await writerOn(nodeA).write([
			httpError(SENDING_FAILED, { occurredAt: at('09:05') }),
			httpError(REPORT_FAILED, { occurredAt: at('09:06') }),
			httpError(SENDING_FAILED, {
				occurredAt: at('09:01'),
				tenantId: GLOBEX,
				organizationId: GLOBEX_ORGANIZATION,
				release: '98.5.0'
			}),
			httpError(SENDING_FAILED, { occurredAt: at('09:09') })
		]);

		expect(await groupOf(SENDING_FAILED)).toEqual(
			expect.objectContaining({
				kind: AdminErrorKind.HTTP,
				errorType: 'HttpException',
				routeOrJob: 'POST /api/invoices/:id/send',
				status: AdminErrorStatus.NEW,
				count: 3,
				tenantsAffected: 2,
				firstSeenAt: at('09:01'),
				lastSeenAt: at('09:09'),
				releases: ['98.4.0', '98.5.0'],
				tenantId: null,
				organizationId: null
			})
		);
		expect(await groupOf(REPORT_FAILED)).toEqual(expect.objectContaining({ count: 1, tenantsAffected: 1 }));
	});

	it('keeps on each occurrence its group, tenant, organization and user', async () => {
		await writerOn(nodeA).write([
			httpError(SENDING_FAILED, { occurredAt: at('09:05') }),
			httpError(SENDING_FAILED, {
				occurredAt: at('09:06'),
				tenantId: GLOBEX,
				organizationId: GLOBEX_ORGANIZATION
			})
		]);

		const group = await groupOf(SENDING_FAILED);
		const stored = await occurrencesOf(SENDING_FAILED);
		expect(
			stored.map(({ groupId, tenantId, organizationId, userId }) => ({
				groupId,
				tenantId,
				organizationId,
				userId
			}))
		).toEqual([
			{ groupId: group.id, tenantId: ACME, organizationId: ACME_ORGANIZATION, userId: MARIE },
			{ groupId: group.id, tenantId: GLOBEX, organizationId: GLOBEX_ORGANIZATION, userId: MARIE }
		]);
	});

	it('adds the next flush to the counts, and a tenant already reached is not counted again', async () => {
		const writer = writerOn(nodeA);
		await writer.write([httpError(SENDING_FAILED, { occurredAt: at('09:05') })]);

		await writer.write([
			httpError(SENDING_FAILED, { occurredAt: at('08:55'), release: '98.3.2' }),
			httpError(SENDING_FAILED, {
				occurredAt: at('10:00'),
				tenantId: GLOBEX,
				organizationId: GLOBEX_ORGANIZATION
			})
		]);

		expect(await groupOf(SENDING_FAILED)).toEqual(
			expect.objectContaining({
				count: 3,
				tenantsAffected: 2,
				firstSeenAt: at('08:55'),
				lastSeenAt: at('10:00'),
				releases: ['98.4.0', '98.3.2']
			})
		);
	});

	it('counts a tenant once when two processes reach it at the same moment', async () => {
		await writerOn(nodeA).write([httpError(SENDING_FAILED, { occurredAt: at('09:05') })]);
		const checkedTogether = barrierOf(2);
		const globexError = () =>
			httpError(SENDING_FAILED, {
				occurredAt: at('09:10'),
				tenantId: GLOBEX,
				organizationId: GLOBEX_ORGANIZATION
			});

		await Promise.all([
			writerCheckingWith(nodeA, checkedTogether).write([globexError()]),
			writerCheckingWith(nodeA, checkedTogether).write([globexError()])
		]);

		expect(await groupOf(SENDING_FAILED)).toEqual(expect.objectContaining({ count: 3, tenantsAffected: 2 }));
	});

	it('adds the counts of occurrences whose group could not be updated at the start of the next write', async () => {
		const groups = new AdminErrorGroupService(nodeA.getRepository(GROUPS) as never, {} as never);
		jest.spyOn(groups, 'addOccurrences').mockRejectedValueOnce(new Error('deadlock detected'));
		const writer = new AdminErrorLogWriter(groups, occurrencesOn(nodeA));

		const failed = writer.write([httpError(SENDING_FAILED, { occurredAt: at('09:05') })]);
		await expect(failed).rejects.toThrow('deadlock detected');
		const uncounted = await groupOf(SENDING_FAILED);
		await writer.write([httpError(REPORT_FAILED, { occurredAt: at('09:06') })]);

		expect(uncounted).toEqual(expect.objectContaining({ count: 0 }));
		expect(await groupOf(SENDING_FAILED)).toEqual(
			expect.objectContaining({ count: 1, tenantsAffected: 1, lastSeenAt: at('09:05') })
		);
	});

	it('counts the occurrences stored before one that could not be stored', async () => {
		const occurrences = occurrencesOn(nodeA);
		const insertOnce = occurrences.insertOnce.bind(occurrences);
		jest.spyOn(occurrences, 'insertOnce')
			.mockImplementationOnce(insertOnce)
			.mockRejectedValueOnce(new Error('disk full'));

		const failed = writerOn(nodeA, occurrences).write([failedRun(), failedRun(EARLIER_OCCURRENCE, EARLIER_RUN)]);

		await expect(failed).rejects.toThrow('disk full');
		expect(await occurrencesOf(BILLING_TIMED_OUT)).toHaveLength(1);
		expect(await groupOf(BILLING_TIMED_OUT)).toEqual(expect.objectContaining({ count: 1 }));
	});

	it('writes a failed run once, whatever the number of passes that read it', async () => {
		const writer = writerOn(nodeA);

		await writer.write([failedRun(), failedRun()]);
		await writer.write([failedRun()]);

		expect(await groupOf(BILLING_TIMED_OUT)).toEqual(
			expect.objectContaining({ kind: AdminErrorKind.JOB, routeOrJob: 'subscription-billing', count: 1 })
		);
		expect(await occurrencesOf(BILLING_TIMED_OUT)).toEqual([
			expect.objectContaining({ id: RUN_OCCURRENCE, jobExecutionId: FAILED_RUN })
		]);
	});

	it('writes a failed run once when two processes write it at the same moment', async () => {
		await writerOn(nodeA).write([failedRun(EARLIER_OCCURRENCE, EARLIER_RUN)]);

		await Promise.all([writerOn(nodeA).write([failedRun()]), writerOn(nodeB).write([failedRun()])]);

		expect(await groupOf(BILLING_TIMED_OUT)).toEqual(expect.objectContaining({ count: 2 }));
		expect(await occurrencesOf(BILLING_TIMED_OUT)).toHaveLength(2);
	});

	it('tells its caller an occurrence is stored already rather than writing it again', async () => {
		await writerOn(nodeA).write([failedRun()]);
		const group = await groupOf(BILLING_TIMED_OUT);
		const { occurrence } = failedRun();

		const inserted = await occurrencesOn(nodeB).insertOnce({
			...occurrence,
			id: RUN_OCCURRENCE,
			groupId: group.id
		});

		expect(inserted).toBe(false);
	});

	it('writes the other groups when one cannot be written, and names the one left out', async () => {
		const orphan = httpError(REPORT_FAILED, {
			occurredAt: at('09:06'),
			tenantId: UNKNOWN_TENANT,
			organizationId: null
		});

		const written = writerOn(nodeA).write([orphan, httpError(SENDING_FAILED, { occurredAt: at('09:05') })]);

		await expect(written).rejects.toThrow('error occurrences were not written: 1 of "HttpException"');
		expect(await groupOf(SENDING_FAILED)).toEqual(expect.objectContaining({ count: 1 }));
		expect(await nodeA.getRepository(OCCURRENCES).count({ where: { tenantId: UNKNOWN_TENANT } })).toBe(0);
	});
});
