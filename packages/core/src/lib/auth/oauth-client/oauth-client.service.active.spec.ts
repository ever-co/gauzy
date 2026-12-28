/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service: the entity graph has
 * to finish initializing before anything applies `@IsEmployeeBelongsToOrganization()`. See the note
 * in `time-tracking/time-log/time-log.service.spec.ts`.
 */
import '../../core/entities/internal';
import { OAuthClientService } from './oauth-client.service';

/**
 * Every request made with an app's access token asks whether the app is still registered, so the answer is reused for
 * a moment; revoking the app on this server is seen at once.
 */

const CLIENT = 'gauzy_planner';

function registry(isRegistered = true) {
	const row = { id: 'row-1', clientId: CLIENT, tenantId: null };
	const state = { isRegistered };
	const count = jest.fn(async () => (state.isRegistered ? 1 : 0));
	const softDelete = jest.fn(async () => {
		state.isRegistered = false;
	});
	const service = new OAuthClientService({ count, softDelete } as any, {} as any);
	Object.assign(service, { findScopedById: async () => row });
	return { service, state, count };
}

afterEach(() => jest.useRealTimers());

describe('OAuthClientService.isClientActive', () => {
	it('reads the registered, active client, once for the requests of the next seconds', async () => {
		const { service, count } = registry();

		expect(await service.isClientActive(CLIENT)).toBe(true);
		expect(await service.isClientActive(CLIENT)).toBe(true);

		expect(count).toHaveBeenCalledTimes(1);
		expect(count).toHaveBeenCalledWith({ where: { clientId: CLIENT, isActive: true, isArchived: false } });
	});

	it('answers no at once after the client is revoked here', async () => {
		const { service } = registry();
		await service.isClientActive(CLIENT);

		await service.softDeleteClient('row-1');

		expect(await service.isClientActive(CLIENT)).toBe(false);
	});

	it('sees a client revoked on another server after a few seconds', async () => {
		jest.useFakeTimers();
		const { service, state } = registry();
		await service.isClientActive(CLIENT);
		state.isRegistered = false;

		jest.advanceTimersByTime(15_001);

		expect(await service.isClientActive(CLIENT)).toBe(false);
	});
});
