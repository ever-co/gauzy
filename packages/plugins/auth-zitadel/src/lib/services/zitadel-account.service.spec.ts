import { ZitadelAccountService } from './zitadel-account.service';

/** The service on a user table whose lookups by address answer with `found`, whatever was asked. */
function buildService(found: Array<Record<string, unknown>>): ZitadelAccountService {
	const query: Record<string, jest.Mock> = {};
	for (const step of ['leftJoinAndSelect', 'where', 'andWhere', 'orderBy']) {
		query[step] = jest.fn(() => query);
	}
	query.getMany = jest.fn(async () => found);

	const users = { createQueryBuilder: () => query };
	return new ZitadelAccountService({} as never, {} as never, users as never, {} as never);
}

describe('ZitadelAccountService.findVerifiedUsersByEmail', () => {
	const ACCOUNT = { id: 'user-1', email: 'Ann@example.com' };

	it('finds the account of the address in any case', async () => {
		await expect(buildService([ACCOUNT]).findVerifiedUsersByEmail('ann@example.com')).resolves.toEqual([ACCOUNT]);
	});

	it('leaves out an account the database only takes for the same address', async () => {
		// As MySQL answers with its usual collations: `é` equals `e`.
		await expect(buildService([ACCOUNT]).findVerifiedUsersByEmail('ann@éxample.com')).resolves.toEqual([]);
	});
});
