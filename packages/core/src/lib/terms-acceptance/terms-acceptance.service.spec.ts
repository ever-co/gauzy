/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or controller — see
 * `channel.controller.spec.ts` for the cycle it avoids.
 */
import '../core/entities/internal';

import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { DataSource, FindOperator } from 'typeorm';
import { ITermsAcceptanceClaim } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { CreateTermsNoticeSeenTable1791000095000 } from '../database/migrations/1791000095000-CreateTermsNoticeSeenTable';
import { TERMS_UPDATE_NOTICE_ENV, TermsAcceptanceService } from './terms-acceptance.service';
import { TermsNoticeSeen } from './terms-notice-seen.entity';

/** The table below is SQLite's, whatever `DB_TYPE` names: the entity picks its column types when it is imported. */
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	isPostgres: () => false,
	isMySQL: () => false
}));

/** The Terms 1.10.0 of the fixed corpus below apply from this day at the earliest; its Privacy Policy sets none. */
jest.mock('./terms-notice', () => {
	const actual = jest.requireActual('./terms-notice');
	actual.TERMS_NOTICE_NOT_BEFORE['tos:gauzy']['1.10.0'] = '2027-01-20';

	return actual;
});

/**
 * A fixed corpus, so the suite says the same thing whichever release of `@ever-co/legal` is installed:
 * the Terms at 1.10.0 (in two languages) with two earlier versions, and the Privacy Policy at 1.0.0.
 */
jest.mock('@ever-co/legal/index.json', () => {
	const published = { product: 'gauzy', publishable: true };
	const history = [
		{ version: '1.9.0', sha256: '9'.repeat(64) },
		{ version: '1.11.0', sha256: 'c'.repeat(64) }
	];

	return {
		documents: [
			{ ...published, document: 'tos', locale: 'en', version: '1.10.0', sha256: 'a'.repeat(64), history },
			{ ...published, document: 'tos', locale: 'de', version: '1.10.0', sha256: 'd'.repeat(64), history },
			{ ...published, document: 'privacy', locale: 'en', version: '1.0.0', sha256: 'b'.repeat(64) }
		]
	};
});

const TERMS = { documentId: 'tos:gauzy', version: '1.10.0', sha256: 'a'.repeat(64), locale: 'en' };
const TERMS_IN_GERMAN = { ...TERMS, sha256: 'd'.repeat(64), locale: 'de' };
const OLDER_TERMS = { ...TERMS, version: '1.9.0', sha256: '9'.repeat(64) };
const NEWER_TERMS = { ...TERMS, version: '1.11.0', sha256: 'c'.repeat(64) };
const PRIVACY = { documentId: 'privacy:gauzy', version: '1.0.0', sha256: 'b'.repeat(64), locale: 'en' };

type Row = Record<string, unknown>;

/** The first-seen dates are kept in a real table, made by the migration: which date wins is the database's answer. */
let database: DataSource;

beforeAll(async () => {
	database = await new DataSource({
		type: 'better-sqlite3',
		database: ':memory:',
		entities: [TermsNoticeSeen],
		migrations: [CreateTermsNoticeSeenTable1791000095000]
	}).initialize();
	jest.spyOn(console, 'log').mockImplementation();
	await database.runMigrations();
});

beforeEach(() => database.getRepository(TermsNoticeSeen).clear());

afterAll(() => database.destroy());

/** The service over a table kept in memory, which applies the conditions it is asked for. */
function setup() {
	const rows: Row[] = [];
	const repository = {
		insert: jest.fn(async (row: Row) => {
			rows.push(row);
		}),
		find: jest.fn(async ({ where }: { where: Row }) =>
			rows.filter((row) =>
				Object.entries(where).every(([column, wanted]) =>
					wanted instanceof FindOperator
						? (wanted.value as unknown as unknown[]).includes(row[column])
						: row[column] === wanted
				)
			)
		)
	};
	const seen = database.getRepository(TermsNoticeSeen);
	const service = new TermsAcceptanceService(repository as never, seen as never);
	const accept = (subjectId: string, claims: ITermsAcceptanceClaim[], tenantId: string | null = 'tenant-1') =>
		service.record(subjectId, claims, { tenantId, method: 'signup-checkbox' });

	return { service, repository, seen, accept };
}

describe('TermsAcceptanceService: the notice about updated Terms', () => {
	const configured = process.env[TERMS_UPDATE_NOTICE_ENV];
	let caller: jest.SpyInstance;

	beforeEach(() => {
		process.env[TERMS_UPDATE_NOTICE_ENV] = 'true';
		caller = jest.spyOn(RequestContext, 'currentUserId').mockReturnValue('user-1');
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1');
		jest.spyOn(RequestContext, 'currentOAuthAppScopes').mockReturnValue(null);
	});

	afterEach(() => {
		jest.useRealTimers();
		jest.restoreAllMocks();

		if (configured === undefined) {
			delete process.env[TERMS_UPDATE_NOTICE_ENV];
		} else {
			process.env[TERMS_UPDATE_NOTICE_ENV] = configured;
		}
	});

	/** What the caller still has to accept, as `documentId@version`. */
	async function pending(service: TermsAcceptanceService, locale?: string): Promise<string[]> {
		return (await service.pendingOfCaller(locale)).map(({ documentId, version }) => `${documentId}@${version}`);
	}

	it('is off by default: no documents and no query', async () => {
		delete process.env[TERMS_UPDATE_NOTICE_ENV];
		const { service, repository } = setup();

		await expect(service.pendingOfCaller()).resolves.toEqual([]);
		expect(repository.find).not.toHaveBeenCalled();
	});

	it.each(['', 'false', 'TRUE', '1', 'yes', ' true'])('stays off when the variable is "%s"', async (value) => {
		process.env[TERMS_UPDATE_NOTICE_ENV] = value;
		const { service, repository } = setup();

		await expect(service.pendingOfCaller()).resolves.toEqual([]);
		expect(repository.find).not.toHaveBeenCalled();
	});

	it('answers every required document for somebody who accepted none, in one query', async () => {
		const { service, repository } = setup();

		await expect(pending(service)).resolves.toEqual(['tos:gauzy@1.10.0', 'privacy:gauzy@1.0.0']);
		expect(repository.find).toHaveBeenCalledTimes(1);
		expect(repository.find.mock.calls[0][0].where['subjectId']).toBe('user-1');
	});

	it('answers the document as it is published, ready to be posted back', async () => {
		const { service } = setup();

		expect((await service.pendingOfCaller())[0]).toMatchObject({ ...TERMS, url: '/legal/tos' });
	});

	it('leaves out what was accepted in its current version', async () => {
		const { service, accept } = setup();
		await accept('user-1', [TERMS]);

		await expect(pending(service)).resolves.toEqual(['privacy:gauzy@1.0.0']);

		await accept('user-1', [PRIVACY]);

		await expect(pending(service)).resolves.toEqual([]);
	});

	it('asks again when only an older version was accepted, comparing versions as numbers', async () => {
		const { service, accept } = setup();
		await accept('user-1', [OLDER_TERMS, PRIVACY]);

		await expect(pending(service)).resolves.toEqual(['tos:gauzy@1.10.0']);

		await accept('user-1', [TERMS]);

		await expect(pending(service)).resolves.toEqual([]);
	});

	it('does not ask for an older text than the one already accepted', async () => {
		const { service, accept } = setup();
		await accept('user-1', [NEWER_TERMS, PRIVACY]);

		await expect(pending(service)).resolves.toEqual([]);
	});

	it('counts the current version accepted in another language', async () => {
		const { service, accept } = setup();
		await accept('user-1', [TERMS_IN_GERMAN, PRIVACY]);

		await expect(pending(service, 'en')).resolves.toEqual([]);
	});

	it('counts an acceptance recorded before the workspace existed', async () => {
		const { service, accept } = setup();
		await accept('user-1', [TERMS, PRIVACY], null);

		await expect(pending(service)).resolves.toEqual([]);
	});

	it("never counts another user's acceptance, in the same tenant or not", async () => {
		const { service, accept } = setup();
		await accept('user-2', [TERMS, PRIVACY]);
		await accept('user-3', [TERMS, PRIVACY], null);

		await expect(pending(service)).resolves.toEqual(['tos:gauzy@1.10.0', 'privacy:gauzy@1.0.0']);

		caller.mockReturnValue('user-2');

		await expect(pending(service)).resolves.toEqual([]);
	});

	it('refuses a request without a user, on or off', async () => {
		caller.mockReturnValue(null);
		const { service } = setup();

		await expect(service.pendingOfCaller()).rejects.toBeInstanceOf(UnauthorizedException);

		delete process.env[TERMS_UPDATE_NOTICE_ENV];

		await expect(service.pendingOfCaller()).rejects.toBeInstanceOf(UnauthorizedException);
	});

	describe('when a person first saw it', () => {
		const NOTICE = { documentId: 'tos:gauzy', version: '1.10.0' };
		const PRIVACY_NOTICE = { documentId: 'privacy:gauzy', version: '1.0.0' };

		/** Only the clock stands still; the database driver keeps its timers. */
		const at = (now: string) => jest.useFakeTimers({ now: new Date(now), doNotFake: ['nextTick', 'setImmediate'] });

		/** The dates of one document in the caller's list. */
		async function dates(service: TermsAcceptanceService, documentId = NOTICE.documentId) {
			const found = (await service.pendingOfCaller()).find((document) => document.documentId === documentId);

			return found && { firstSeenAt: found.firstSeenAt, appliesFrom: found.appliesFrom };
		}

		it('is not recorded by asking for the list, which counts from now instead', async () => {
			at('2027-02-10T12:00:00.000Z');
			const { service, seen } = setup();

			await expect(dates(service)).resolves.toEqual({ firstSeenAt: null, appliesFrom: '2027-03-12' });
			await expect(seen.count()).resolves.toBe(0);
		});

		it('is recorded for the person and the tenant of the session, by the clock of the server', async () => {
			at('2027-01-05T09:30:00.250Z');
			const { service, seen } = setup();

			await expect(service.markSeenByCaller(NOTICE)).resolves.toEqual({
				firstSeenAt: '2027-01-05T09:30:00.250Z',
				appliesFrom: '2027-02-04'
			});
			await expect(seen.find()).resolves.toEqual([
				{ ...NOTICE, userId: 'user-1', tenantId: 'tenant-1', firstSeenAt: new Date('2027-01-05T09:30:00.250Z') }
			]);
		});

		it('takes nobody else from the request, whatever it names', async () => {
			const { service, seen } = setup();

			await service.markSeenByCaller({ ...NOTICE, userId: 'user-2', tenantId: 'tenant-2' } as never);

			await expect(seen.find()).resolves.toEqual([
				expect.objectContaining({ userId: 'user-1', tenantId: 'tenant-1' })
			]);
		});

		it('keeps the first date, for a repeated call and in the list', async () => {
			at('2027-01-05T09:30:00.000Z');
			const { service, seen } = setup();
			await service.markSeenByCaller(NOTICE);
			at('2027-01-19T18:00:00.000Z');
			const first = { firstSeenAt: '2027-01-05T09:30:00.000Z', appliesFrom: '2027-02-04' };

			await expect(service.markSeenByCaller(NOTICE)).resolves.toEqual(first);
			await expect(dates(service)).resolves.toEqual(first);
			await expect(seen.count()).resolves.toBe(1);
		});

		it('is one row and one answer for two tabs at once', async () => {
			const { service, seen } = setup();

			const [one, other] = await Promise.all([
				service.markSeenByCaller(NOTICE),
				service.markSeenByCaller(NOTICE)
			]);

			expect(one).toEqual(other);
			await expect(seen.count()).resolves.toBe(1);
		});

		it('is a date of its own for each person and each document', async () => {
			at('2027-01-05T09:30:00.000Z');
			const { service, seen } = setup();
			await service.markSeenByCaller(NOTICE);
			caller.mockReturnValue('user-2');
			at('2027-02-01T09:30:00.000Z');

			await expect(dates(service)).resolves.toEqual({ firstSeenAt: null, appliesFrom: '2027-03-03' });

			await service.markSeenByCaller(NOTICE);
			await service.markSeenByCaller(PRIVACY_NOTICE);

			await expect(dates(service)).resolves.toMatchObject({ firstSeenAt: '2027-02-01T09:30:00.000Z' });
			await expect(seen.count()).resolves.toBe(3);
		});

		it('names no day for a version that sets none', async () => {
			const { service } = setup();

			await expect(service.markSeenByCaller(PRIVACY_NOTICE)).resolves.toEqual({
				firstSeenAt: expect.any(String),
				appliesFrom: null
			});
			await expect(dates(service, PRIVACY_NOTICE.documentId)).resolves.toMatchObject({ appliesFrom: null });
		});

		it.each([undefined, '', 'false', 'TRUE', '1'])('is not recorded while the variable is "%s"', async (value) => {
			if (value === undefined) {
				delete process.env[TERMS_UPDATE_NOTICE_ENV];
			} else {
				process.env[TERMS_UPDATE_NOTICE_ENV] = value;
			}
			const { service, seen } = setup();

			await expect(service.markSeenByCaller(NOTICE)).resolves.toEqual({ firstSeenAt: null, appliesFrom: null });
			await expect(seen.count()).resolves.toBe(0);
		});

		it.each([
			['another version', { ...NOTICE, version: '1.9.0' }],
			['an unknown document', { ...NOTICE, documentId: 'tos:other' }]
		])('is refused for %s, which has no notice', async (_case, notice) => {
			const { service, seen } = setup();

			await expect(service.markSeenByCaller(notice)).rejects.toBeInstanceOf(BadRequestException);
			await expect(seen.count()).resolves.toBe(0);
		});

		it('is refused without a user, and to a third-party application', async () => {
			const { service, seen } = setup();
			jest.spyOn(RequestContext, 'currentOAuthAppScopes').mockReturnValue(['write']);

			await expect(service.markSeenByCaller(NOTICE)).rejects.toBeInstanceOf(ForbiddenException);

			caller.mockReturnValue(null);

			await expect(service.markSeenByCaller(NOTICE)).rejects.toBeInstanceOf(UnauthorizedException);
			await expect(seen.count()).resolves.toBe(0);
		});
	});
});
