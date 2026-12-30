import { sessionManager } from './session-manager';

/**
 * The logout tool deletes every session of the user it signs out (`invalidateUserSessions`) and reports how many. The
 * session manager also tells its listeners (the HTTP transport, which aborts the session's calls) of each session it
 * deletes on purpose. Listing the user's sessions first, to tell of them, dropped a session that had expired but was
 * still stored, unannounced, and the logout then counted one session fewer than before. Such a session is deleted by
 * the logout all the same: it is counted, and told of, with the others.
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

describe('SessionManager — the sessions a logout deletes', () => {
	const heard: string[] = [];
	let stopHearing: () => void;

	beforeEach(() => {
		heard.length = 0;
		stopHearing = sessionManager.onSessionDeleted((sessionId) => heard.push(sessionId));
	});

	afterEach(() => stopHearing());

	afterAll(() => sessionManager.shutdown());

	/** A session of the user, which expired a moment ago but is still stored (the store cleans up now and then) */
	async function expiredSessionOf(userId: string): Promise<string> {
		const session = await sessionManager.createSession({ userId });
		const stored = (sessionManager as any).sessionStore.sessions.get(session.id);
		stored.expiresAt = new Date(Date.now() - 1000);
		return session.id;
	}

	it('counts and tells of a session that expired but was still stored, as the others', async () => {
		const expired = await expiredSessionOf('user-expired');
		const live = (await sessionManager.createSession({ userId: 'user-expired' })).id;

		const deleted = sessionManager.invalidateUserSessions('user-expired');

		expect(deleted).toBe(2);
		expect([...heard].sort()).toEqual([expired, live].sort());
	});

	it('CONTROL: tells of no session that expires and is cleaned up, as it is not deleted on purpose', async () => {
		const expired = await expiredSessionOf('user-cleaned');

		// The store deletes an expired session it is asked for
		expect(sessionManager.getSession(expired)).toBeNull();
		expect(heard).toEqual([]);
		expect(sessionManager.invalidateUserSessions('user-cleaned')).toBe(0);
	});
});
