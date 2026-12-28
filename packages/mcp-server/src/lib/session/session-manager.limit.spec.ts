import { authManager } from '../common/auth-manager';
import { runWithAuthKey } from '../common/auth-context';
import { sessionManager } from './session-manager';

/**
 * A user keeps at most five sessions: a new one ends the one used longest ago. `POST /sse/session` takes the user id
 * from the request, before any login, so a session asked for that way ends none that somebody signed in to.
 */

// What the session store writes to the log is not what these tests read
jest.mock('@nestjs/common', () => {
	class SilentLogger {
		log = () => undefined;
		warn = () => undefined;
		error = () => undefined;
		debug = () => undefined;
	}
	return { ...jest.requireActual('@nestjs/common'), Logger: SilentLogger };
});

const LIMIT = 5;

describe('SessionManager — the limit of sessions per user', () => {
	afterAll(() => sessionManager.shutdown());

	/** The login of a user, kept for one auth key as the login tool keeps it */
	function signIn(authKey: string, userId: string): void {
		const tokenData = { accessToken: 'token', userId, expiresAt: new Date(Date.now() + 3600000) };
		(authManager as any).keyedStates.set(authKey, { tokenData });
	}

	/** A session a client asked for by naming the user, then signed in to */
	async function signedInSessionOf(userId: string): Promise<string> {
		const { id } = await sessionManager.createSession({ userId });
		signIn(id, userId);
		return id;
	}

	async function claimSessions(userId: string, count: number): Promise<string[]> {
		const ids: string[] = [];
		for (let i = 0; i < count; i++) {
			ids.push((await sessionManager.createSession({ userId })).id);
		}
		return ids;
	}

	it('keeps a signed-in session while others only name its user', async () => {
		const signedIn = await signedInSessionOf('user-named');

		await claimSessions('user-named', LIMIT * 3);

		expect(sessionManager.getSession(signedIn)?.id).toBe(signedIn);
		expect(authManager.holdsLogin(signedIn)).toBe(true);
	});

	it('still limits the sessions that only name a user', async () => {
		const ids = await claimSessions('user-claimed', LIMIT + 2);

		const left = sessionManager.getUserSessions('user-claimed').map(({ id }) => id);
		expect(left).toHaveLength(LIMIT);
		expect(left).toContain(ids[ids.length - 1]);
	});

	it('CONTROL: a session of a login still takes the place of a signed-in one', async () => {
		for (let i = 0; i < LIMIT; i++) {
			await signedInSessionOf('user-login');
		}
		signIn('caller', 'user-login');

		const created = await runWithAuthKey('caller', () => sessionManager.createSessionFromAuth());

		const left = sessionManager.getUserSessions('user-login').map(({ id }) => id);
		expect(left).toHaveLength(LIMIT);
		expect(left).toContain(created.id);
	});
});
