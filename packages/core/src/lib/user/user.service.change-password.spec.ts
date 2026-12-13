/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service — see
 * `channel.controller.spec.ts` for the cycle it avoids.
 */
import '../core/entities/internal';

import { UserService } from './user.service';

/**
 * A password reset asks `changePassword` to clear the refresh token stored at the last sign-in, in the same write as
 * the new hash, so no session opened before the reset can refresh after it; a rehash at sign-in, which keeps the
 * password, does not.
 */
describe('UserService.changePassword — sessions', () => {
	const service = () => {
		const users = Object.create(UserService.prototype) as UserService;
		const update = jest.spyOn(users, 'update').mockResolvedValue({ affected: 1 } as never);
		return { users, update };
	};

	it('clears the stored refresh token with the new hash when asked to end the sessions', async () => {
		const { users, update } = service();

		await users.changePassword('user-1', 'new-hash', { endSessions: true });

		expect(update).toHaveBeenCalledTimes(1);
		expect(update).toHaveBeenCalledWith('user-1', { hash: 'new-hash', refreshToken: null });
	});

	it('CONTROL: a rehash at sign-in writes the hash only', async () => {
		const { users, update } = service();

		await users.changePassword('user-1', 'rehashed');

		expect(update).toHaveBeenCalledWith('user-1', { hash: 'rehashed' });
	});
});
