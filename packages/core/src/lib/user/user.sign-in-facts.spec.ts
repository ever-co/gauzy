// Prime the entity graph first: entering it through the controller trips the pre-existing circular imports.
import '../core/entities/internal';

import { Logger } from '@nestjs/common';
import { instanceToPlain } from 'class-transformer';
import {
	IPagination,
	IUser,
	IUserSignInFacts,
	IUserSignInFactsSource,
	IUserWithSignInFacts,
	PermissionsEnum,
	UserTypeEnum
} from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { User } from '../core/entities/internal';
import { UserController } from './user.controller';

const ACME = '11111111-1111-4111-8111-111111111111';
const MARIE = '6f1c2a40-0000-4000-8000-000000000001';
const ZOE = '6f1c2a40-0000-4000-8000-000000000002';

const ZOE_FACTS: IUserSignInFacts = {
	userId: ZOE,
	lastLoginAt: new Date('2026-11-02T09:00:00.000Z'),
	userType: UserTypeEnum.INTERNAL,
	invitation: {
		inviteId: '22222222-2222-4222-8222-222222222222',
		invitedByUserId: MARIE,
		invitedByName: 'Marie Curie',
		organizationId: ACME,
		invitedAt: new Date('2026-10-30T08:00:00.000Z')
	}
};

type ListRoute = 'findAll' | 'pagination';

/** A page of two users of Acme, as the user service answers it: entity instances carrying their credential columns. */
function pageOfUsers(): IPagination<User> {
	const marie = new User({ id: MARIE, tenantId: ACME, firstName: 'Marie', hash: 'bcrypt-digest-of-marie' });
	const zoe = new User({ id: ZOE, tenantId: ACME, firstName: 'Zoe', hash: 'bcrypt-digest-of-zoe' });
	return { items: [marie, zoe], total: 2 };
}

function world(options: { source?: boolean; permissions?: PermissionsEnum[] } = {}) {
	const page = pageOfUsers();
	const userService = {
		findAll: jest.fn<Promise<IPagination<User>>, [unknown]>(async () => page),
		paginate: jest.fn<Promise<IPagination<User>>, [unknown]>(async () => page)
	};
	const factsFor = jest.fn(async (): Promise<IUserSignInFacts[]> => [ZOE_FACTS]);
	let source: IUserSignInFactsSource | undefined;
	if (options.source !== false) {
		source = { factsFor };
	}
	const granted = options.permissions ?? [PermissionsEnum.ORG_USERS_VIEW];
	jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) => granted.includes(permission));
	const controller = new UserController(userService as never, {} as never, {} as never, {} as never, source);
	return { controller, userService, factsFor, page };
}

function serviceReadOf(route: ListRoute): 'findAll' | 'paginate' {
	if (route === 'findAll') {
		return 'findAll';
	}
	return 'paginate';
}

describe('Sign-in facts on the user list routes (platform-administration T20)', () => {
	afterEach(() => jest.restoreAllMocks());

	describe.each<ListRoute>(['findAll', 'pagination'])('%s', (route) => {
		it('answers a request without the flag exactly as before: same options, same page, nothing else read', async () => {
			const { controller, userService, factsFor, page } = world();
			const options = { where: { tenantId: ACME }, take: 10 };

			const answer = await controller[route](options as never);

			expect(userService[serviceReadOf(route)]).toHaveBeenCalledWith(options);
			expect(userService[serviceReadOf(route)].mock.calls[0][0]).toBe(options);
			expect(answer).toBe(page);
			expect(factsFor).not.toHaveBeenCalled();
			expect(answer.items.map((user) => Object.keys(user).includes('signInFacts'))).toEqual([false, false]);
		});

		it('reads the list as asked and nothing more when the flag is stated as false', async () => {
			const { controller, userService, factsFor, page } = world();
			const query = { take: 10, includeSignInFacts: 'false' };

			const answer = await controller[route](query as never, query as never);

			expect(userService[serviceReadOf(route)]).toHaveBeenCalledTimes(1);
			expect(userService[serviceReadOf(route)].mock.calls[0][0]).toBe(query);
			expect(answer).toBe(page);
			expect(factsFor).not.toHaveBeenCalled();
			expect(answer.items.map((user) => Object.keys(user).includes('signInFacts'))).toEqual([false, false]);
		});

		it('attaches the facts of each listed user when asked, reading the list without the flag', async () => {
			const { controller, userService, factsFor } = world();
			const query = { take: 10, includeSignInFacts: 'true' };

			const answer = await controller[route](query as never, query as never);

			expect(userService[serviceReadOf(route)]).toHaveBeenCalledWith({ take: 10 });
			expect(factsFor).toHaveBeenCalledWith([MARIE, ZOE]);
			const [marie, zoe] = answer.items as Array<IUser & IUserWithSignInFacts>;
			expect(zoe.signInFacts).toEqual(ZOE_FACTS);
			expect(Object.keys(marie).includes('signInFacts')).toBe(false);
		});

		it('keeps every user an entity instance, so its credential columns stay redacted', async () => {
			const { controller } = world();
			const query = { includeSignInFacts: 'true' };

			const answer = await controller[route](query as never, query as never);
			const [, zoe] = answer.items;
			const serialized = instanceToPlain(zoe);

			expect(zoe).toBeInstanceOf(User);
			expect(serialized['hash']).toBeUndefined();
			expect(serialized['signInFacts']['invitation']['invitedByUserId']).toBe(MARIE);
		});

		it('answers as before when no facts source is bound', async () => {
			const { controller, page } = world({ source: false });
			const query = { includeSignInFacts: 'true' };

			const answer = await controller[route](query as never, query as never);

			expect(answer).toBe(page);
			expect(answer.items.map((user) => Object.keys(user).includes('signInFacts'))).toEqual([false, false]);
		});

		it('answers the list without facts when they cannot be read', async () => {
			const { controller, factsFor, page } = world();
			jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
			factsFor.mockRejectedValueOnce(new Error('The facts table is locked'));
			const query = { includeSignInFacts: 'true' };

			const answer = await controller[route](query as never, query as never);

			expect(factsFor).toHaveBeenCalledTimes(1);
			expect(answer).toBe(page);
			expect(answer.items.map((user) => user.id)).toEqual([MARIE, ZOE]);
			expect(answer.items.map((user) => Object.keys(user).includes('signInFacts'))).toEqual([false, false]);
		});

		it('gives no facts to a caller without ORG_USERS_VIEW', async () => {
			const { controller, factsFor } = world({ permissions: [] });
			const query = { includeSignInFacts: 'true' };

			const answer = await controller[route](query as never, query as never);

			expect(factsFor).not.toHaveBeenCalled();
			expect(answer.items.map((user) => Object.keys(user).includes('signInFacts'))).toEqual([false, false]);
		});
	});
});
