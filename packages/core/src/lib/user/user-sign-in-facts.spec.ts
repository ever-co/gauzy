// Prime the entity graph first: entering it through the request context trips the pre-existing circular imports.
import '../core/entities/internal';

import { Logger } from '@nestjs/common';
import {
	ID,
	IUser,
	IUserSignInFacts,
	IUserSignInFactsSource,
	IUserWithSignInFacts,
	PermissionsEnum,
	UserTypeEnum
} from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { attachSignInFacts } from './user-sign-in-facts';

const MARIE = '6f1c2a40-0000-4000-8000-000000000001';
const ZOE = '6f1c2a40-0000-4000-8000-000000000002';

const ZOE_FACTS: IUserSignInFacts = {
	userId: ZOE,
	lastLoginAt: new Date('2026-11-02T09:00:00.000Z'),
	userType: UserTypeEnum.INTERNAL,
	invitation: null
};

/** A driver's refusal, whose message quotes the ids the query named, as an ORM reports it. */
class DriverException extends Error {
	override readonly name = 'DriverException';

	constructor() {
		super(`select * from "user" where "id" in ('${MARIE}', '${ZOE}') - too many SQL variables`);
	}
}

function listOfUsers(): IUser[] {
	return [{ id: MARIE, firstName: 'Marie', email: 'marie@example.com' } as IUser, { id: ZOE } as IUser];
}

function sourceOver(factsFor: (userIds: ID[]) => Promise<IUserSignInFacts[]>): IUserSignInFactsSource {
	return { factsFor };
}

describe('attachSignInFacts', () => {
	let warn: jest.SpyInstance;

	beforeEach(() => {
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation(
			(permission) => permission === PermissionsEnum.ORG_USERS_VIEW
		);
		warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
	});

	afterEach(() => jest.restoreAllMocks());

	it('attaches the facts it reads, and logs nothing', async () => {
		const users = listOfUsers();

		await attachSignInFacts(
			users,
			sourceOver(async () => [ZOE_FACTS])
		);

		expect((users[1] as IUserWithSignInFacts).signInFacts).toBe(ZOE_FACTS);
		expect(Object.keys(users[0])).not.toContain('signInFacts');
		expect(warn).not.toHaveBeenCalled();
	});

	it.each<[string, () => Promise<IUserSignInFacts[]>]>([
		['rejects', () => Promise.reject(new DriverException())],
		[
			'throws before it answers a promise',
			() => {
				throw new DriverException();
			}
		],
		['answers no list', async () => undefined as never]
	])('leaves the users as they are and resolves when the source %s', async (_, factsFor) => {
		const users = listOfUsers();

		await expect(attachSignInFacts(users, sourceOver(factsFor))).resolves.toBeUndefined();

		expect(users).toEqual(listOfUsers());
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it('logs the failure by its name only, never a user id or address the message quotes', async () => {
		await attachSignInFacts(
			listOfUsers(),
			sourceOver(() => Promise.reject(new DriverException()))
		);

		const logged = JSON.stringify(warn.mock.calls);
		expect(logged).toContain('DriverException');
		for (const personal of [MARIE, ZOE, 'marie@example.com', 'select']) {
			expect(logged).not.toContain(personal);
		}
	});
});
