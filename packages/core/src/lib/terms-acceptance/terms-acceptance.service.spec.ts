/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or controller — see
 * `channel.controller.spec.ts` for the cycle it avoids.
 */
import '../core/entities/internal';

import { UnauthorizedException } from '@nestjs/common';
import { FindOperator } from 'typeorm';
import { ITermsAcceptanceClaim } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { TERMS_UPDATE_NOTICE_ENV, TermsAcceptanceService } from './terms-acceptance.service';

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
	const service = new TermsAcceptanceService(repository as never);
	const accept = (subjectId: string, claims: ITermsAcceptanceClaim[], tenantId: string | null = 'tenant-1') =>
		service.record(subjectId, claims, { tenantId, method: 'signup-checkbox' });

	return { service, repository, accept };
}

describe('TermsAcceptanceService.pendingOfCaller', () => {
	const configured = process.env[TERMS_UPDATE_NOTICE_ENV];
	let caller: jest.SpyInstance;

	beforeEach(() => {
		process.env[TERMS_UPDATE_NOTICE_ENV] = 'true';
		caller = jest.spyOn(RequestContext, 'currentUserId').mockReturnValue('user-1');
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1');
	});

	afterEach(() => {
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
});
