import 'reflect-metadata';
import { sign } from 'jsonwebtoken';
import { RequestContext } from '../../core/context/request-context';
import { proveAddressForSession, sessionProvesAddress } from './session-address-proof';
import { IUserSessionClaims, sessionForMint } from './user-session-claims';

const MARIE = { id: 'marie-user-id', email: 'marie@example.com' };
const PAUL = { id: 'paul-user-id', email: 'marie@example.com' };

/** A request made by `userId` (null on a public route) with a bearer token carrying `claims`. */
function inRequest(userId: string | null, claims?: Partial<IUserSessionClaims>) {
	jest.spyOn(RequestContext, 'currentRequest').mockReturnValue({} as never);
	jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(userId);
	const token = claims ? sign({ id: userId, ...claims }, 'any-key') : null;
	jest.spyOn(RequestContext, 'currentToken').mockReturnValue(token);
}

/** The claims of a session opened for `user` by someone who proved they hold the address. */
function provenSessionOf(user: { id: string; email: string }): IUserSessionClaims {
	inRequest(null);
	proveAddressForSession(user);
	return sessionForMint(user.id).claims;
}

afterEach(() => jest.restoreAllMocks());

describe('the proof a session carries that its user holds the address', () => {
	it('is accepted for the user, session and address it was written for', () => {
		inRequest(MARIE.id, provenSessionOf(MARIE));

		expect(sessionProvesAddress(MARIE)).toBe(true);
	});

	it('compares the address without its case', () => {
		inRequest(MARIE.id, provenSessionOf(MARIE));

		expect(sessionProvesAddress({ ...MARIE, email: 'Marie@Example.com' })).toBe(true);
	});

	it('stays with the session when its tokens are renewed', () => {
		const claims = provenSessionOf(MARIE);
		inRequest(MARIE.id, claims);

		expect(sessionForMint(MARIE.id).claims).toEqual(claims);
	});

	it('is absent from a session opened without it', () => {
		inRequest(null);
		const { claims } = sessionForMint(MARIE.id);
		inRequest(MARIE.id, claims);

		expect(claims.addressProof).toBeUndefined();
		expect(sessionProvesAddress(MARIE)).toBe(false);
	});

	it('says nothing once the account moved to another address', () => {
		inRequest(MARIE.id, provenSessionOf(MARIE));

		expect(sessionProvesAddress({ ...MARIE, email: 'someone.else@example.com' })).toBe(false);
	});

	it('says nothing for another user or another session', () => {
		const claims = provenSessionOf(MARIE);

		inRequest(PAUL.id, claims);
		expect(sessionProvesAddress(PAUL)).toBe(false);

		inRequest(MARIE.id, { ...claims, sessionId: 'another-session' });
		expect(sessionProvesAddress(MARIE)).toBe(false);
	});

	it('is refused when it was not written by this server', () => {
		const { addressProof: _addressProof, ...claims } = provenSessionOf(MARIE);

		inRequest(MARIE.id, { ...claims, addressProof: 'true' });
		expect(sessionProvesAddress(MARIE)).toBe(false);
	});
});
