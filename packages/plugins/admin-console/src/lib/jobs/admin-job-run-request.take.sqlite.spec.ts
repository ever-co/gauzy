/**
 * A run request is taken once across processes: two worker nodes, each with its own connection to one SQLite
 * database, read the same pending request and take it at the same moment, and the database lets exactly one of
 * them have it, because the status is compared and set in the one statement that takes it.
 *
 * The tables are the console's own migrations; the services are the real ones over a TypeORM repository of the
 * request table. `@gauzy/core` is the kernel's CRUD base and the few parts the services use: its barrel boots the
 * whole application graph.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('../testing/job-services-core').jobServicesCore(),
	...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers')
}));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, EntitySchema } from 'typeorm';
import { AdminJobRunRequestStatus } from '@gauzy/contracts';
import { CreateAdminJobsAndErrorsTables1791000029100 } from '../database/migrations/1791000029100-CreateAdminJobsAndErrorsTables';
import { AddAdminJobRunRequestPendingIndex1791000029190 } from '../database/migrations/1791000029190-AddAdminJobRunRequestPendingIndex';
import { AdminJobRunRequest } from './admin-job-run-request.entity';
import { AdminJobRunRequestService } from './admin-job-run-request.service';

const NODE_A = 'worker-a:41';
const NODE_B = 'worker-b:42';
const MARIE = '6f1c2a40-0000-4000-8000-000000000001';

/** The node that holds a request, from whether node A took it. */
function holderOf(takenByA: boolean): string {
	if (takenByA) {
		return NODE_A;
	}
	return NODE_B;
}

/** The request table's columns as the services read and write them. */
const RUN_REQUESTS = new EntitySchema<AdminJobRunRequest>({
	name: 'AdminJobRunRequest',
	tableName: 'admin_job_run_request',
	columns: {
		id: { type: 'varchar', primary: true },
		createdAt: { type: 'datetime' },
		updatedAt: { type: 'datetime' },
		deletedAt: { type: 'datetime', nullable: true },
		tenantId: { type: 'varchar', nullable: true },
		organizationId: { type: 'varchar', nullable: true },
		jobId: { type: 'varchar' },
		requestedById: { type: 'varchar', nullable: true },
		status: { type: 'varchar' },
		takenByNode: { type: 'varchar', nullable: true },
		executionId: { type: 'varchar', nullable: true },
		idempotencyKey: { type: 'varchar', nullable: true }
	}
});

describe('AdminJobRunRequestService on two nodes sharing one database', () => {
	let dbPath: string;
	let nodeA: DataSource;
	let nodeB: DataSource;
	let sequence = 0;

	const connect = async (): Promise<DataSource> => {
		const dataSource = new DataSource({
			type: 'better-sqlite3',
			database: dbPath,
			entities: [RUN_REQUESTS],
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		return dataSource;
	};

	const servicesOn = (dataSource: DataSource) =>
		new AdminJobRunRequestService(dataSource.getRepository(RUN_REQUESTS) as never, {} as never, {} as never);

	const pendingRequest = async (jobId: string): Promise<string> => {
		sequence += 1;
		const id = `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
		await nodeA.query(
			`INSERT INTO "admin_job_run_request" ("id", "jobId", "status", "requestedById") VALUES (?, ?, 'PENDING', ?)`,
			[id, jobId, MARIE]
		);
		return id;
	};

	const rowOf = async (id: string) => {
		const [row] = await nodeB.query(
			`SELECT "status", "takenByNode", "executionId" FROM "admin_job_run_request" WHERE "id" = ?`,
			[id]
		);
		return row;
	};

	beforeEach(async () => {
		dbPath = path.join(
			os.tmpdir(),
			`gauzy-admin-run-request-take-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
		);
		nodeA = await connect();
		await nodeA.query('CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)');
		await nodeA.query('CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)');
		const queryRunner = nodeA.createQueryRunner();
		await new CreateAdminJobsAndErrorsTables1791000029100().up(queryRunner);
		await new AddAdminJobRunRequestPendingIndex1791000029190().up(queryRunner);
		await queryRunner.release();
		nodeB = await connect();
	});

	afterEach(async () => {
		await nodeA.destroy();
		await nodeB.destroy();
		fs.rmSync(dbPath, { force: true });
	});

	it('lets one of two nodes that both read the request pending take it', async () => {
		const id = await pendingRequest('outbox-dispatch');
		const onA = servicesOn(nodeA);
		const onB = servicesOn(nodeB);
		const [readByA] = await onA.listPending();
		const [readByB] = await onB.listPending();

		const taken = await Promise.all([onA.take(readByA.id, NODE_A), onB.take(readByB.id, NODE_B)]);

		expect(readByA.id).toBe(id);
		expect(readByB.id).toBe(id);
		expect(taken.filter(Boolean)).toHaveLength(1);
		const winner = holderOf(taken[0]);
		expect(await rowOf(id)).toEqual({
			status: AdminJobRunRequestStatus.TAKEN,
			takenByNode: winner,
			executionId: null
		});
	});

	it('never hands one request to both nodes, over many requests taken at once', async () => {
		const ids = [];
		for (let job = 0; job < 25; job++) {
			ids.push(await pendingRequest(`job-${job}`));
		}
		const onA = servicesOn(nodeA);
		const onB = servicesOn(nodeB);

		// Every request is taken by both nodes at once, half of them with node B asking first.
		const races = ids.map((id, index) => {
			const firstB = index % 2 === 1;
			if (firstB) {
				return Promise.all([onB.take(id, NODE_B), onA.take(id, NODE_A)]).then(([b, a]) => ({ id, a, b }));
			}
			return Promise.all([onA.take(id, NODE_A), onB.take(id, NODE_B)]).then(([a, b]) => ({ id, a, b }));
		});
		const outcomes = await Promise.all(races);

		for (const outcome of outcomes) {
			const takenOnce = outcome.a !== outcome.b;
			expect({ id: outcome.id, takenOnce }).toEqual({ id: outcome.id, takenOnce: true });
			const holder = (await rowOf(outcome.id)).takenByNode;
			const expectedHolder = holderOf(outcome.a);
			expect(holder).toBe(expectedHolder);
		}
	});

	it('settles the request once, with the run it started', async () => {
		const id = await pendingRequest('outbox-dispatch');
		const onA = servicesOn(nodeA);
		const onB = servicesOn(nodeB);
		await onA.take(id, NODE_A);
		const run = '7a2d0c10-0000-4000-8000-000000000001';

		const settled = await Promise.all([
			onA.settle(id, { status: AdminJobRunRequestStatus.DONE, executionId: run }),
			onB.settle(id, { status: AdminJobRunRequestStatus.REFUSED, executionId: null })
		]);

		expect(settled).toEqual([true, false]);
		expect(await rowOf(id)).toEqual({
			status: AdminJobRunRequestStatus.DONE,
			takenByNode: NODE_A,
			executionId: run
		});
	});

	it('lets a new request of the job be written once the taken one left the pending set', async () => {
		const first = await pendingRequest('outbox-dispatch');
		const onA = servicesOn(nodeA);

		await onA.take(first, NODE_A);

		await expect(pendingRequest('outbox-dispatch')).resolves.toEqual(expect.any(String));
	});
});
