import '../core/entities/internal';

import { firstValueFrom, throwError } from 'rxjs';
import { inspect } from 'node:util';
import { GauzyCloudTenantMigrateHandler } from './commands/handlers/gauzy-cloud-tenant.migrate.handler';
import { GauzyCloudUserMigrateHandler } from './commands/handlers/gauzy-cloud-user.migrate.handler';
import { GauzyCloudTenantMigrateCommand } from './commands/gauzy-cloud-tenant.migrate.command';
import { GauzyCloudUserMigrateCommand } from './commands/gauzy-cloud-user.migrate.command';

/**
 * A refused call to the cloud API rejects with the HTTP client's error, whose `config` holds the request that was
 * sent: the new account's password, or the bearer token. The handlers log the status and the message only.
 */
describe('Gauzy Cloud migration: what a refused call writes to the log', () => {
	const PASSWORD = 'plain-password-of-the-person';
	const TOKEN = 'bearer-token-of-the-person';
	const refusal = Object.assign(new Error('Request failed with status code 409'), {
		config: { data: JSON.stringify({ password: PASSWORD }), headers: { Authorization: `Bearer ${TOKEN}` } },
		response: { status: 409, data: {} }
	});
	let log: jest.SpyInstance;

	beforeEach(() => {
		log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});
	afterEach(() => jest.restoreAllMocks());

	const logged = () => inspect(log.mock.calls, { depth: null });

	it('keeps the password of the migrated user out', async () => {
		const handler = new GauzyCloudUserMigrateHandler({ migrateUser: () => throwError(() => refusal) } as never);
		const answer = await handler.execute(new GauzyCloudUserMigrateCommand({ password: PASSWORD } as never));

		await expect(firstValueFrom(answer)).rejects.toThrow();

		expect(logged()).toContain('409');
		expect(logged()).not.toContain(PASSWORD);
	});

	it('keeps the token of the migrated tenant out', async () => {
		const cloudService = { migrateTenant: () => throwError(() => refusal) };
		const handler = new GauzyCloudTenantMigrateHandler(cloudService as never, {} as never, {} as never);
		const answer = await handler.execute(new GauzyCloudTenantMigrateCommand({} as never, TOKEN));

		expect(await firstValueFrom(answer)).toBe(refusal);

		expect(logged()).toContain('409');
		expect(logged()).not.toContain(TOKEN);
	});
});
