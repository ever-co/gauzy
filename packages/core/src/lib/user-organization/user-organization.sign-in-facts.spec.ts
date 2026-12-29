// Prime the entity graph first: entering it through the controller trips the pre-existing circular imports.
import '../core/entities/internal';

import { Logger } from '@nestjs/common';
import {
	IPagination,
	IUser,
	IUserOrganization,
	IUserSignInFacts,
	IUserSignInFactsSource,
	IUserWithSignInFacts,
	PermissionsEnum,
	UserTypeEnum
} from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { User } from '../core/entities/internal';
import { UserOrganizationController } from './user-organization.controller';

const ACME = '11111111-1111-4111-8111-111111111111';
const ACME_ORGANIZATION = '33333333-3333-4333-8333-333333333333';
const MARIE = '6f1c2a40-0000-4000-8000-000000000001';
const ZOE = '6f1c2a40-0000-4000-8000-000000000002';

const ZOE_FACTS: IUserSignInFacts = {
	userId: ZOE,
	lastLoginAt: null,
	userType: UserTypeEnum.INTERNAL,
	invitation: null
};

/** The memberships of Acme as the users page reads them: with their users, and one read without the relation. */
function pageOfMemberships(): IPagination<IUserOrganization> {
	const membership = (id: string, user?: IUser): IUserOrganization => ({
		id,
		tenantId: ACME,
		organizationId: ACME_ORGANIZATION,
		isDefault: true,
		isActive: true,
		user
	});
	return {
		items: [
			membership('m-1', new User({ id: MARIE, tenantId: ACME })),
			membership('m-2', new User({ id: ZOE, tenantId: ACME })),
			membership('m-3')
		],
		total: 3
	};
}

function world(options: { source?: boolean; permissions?: PermissionsEnum[] } = {}) {
	const page = pageOfMemberships();
	const service = {
		findUserOrganizations: jest.fn<Promise<IPagination<IUserOrganization>>, [unknown, boolean]>(async () => page)
	};
	const factsFor = jest.fn(async (): Promise<IUserSignInFacts[]> => [ZOE_FACTS]);
	let source: IUserSignInFactsSource | undefined;
	if (options.source !== false) {
		source = { factsFor };
	}
	const granted = options.permissions ?? [PermissionsEnum.ORG_USERS_VIEW];
	jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) => granted.includes(permission));
	const controller = new UserOrganizationController(service as never, {} as never, source);
	return { controller, service, factsFor, page };
}

function factsOf(page: IPagination<IUserOrganization>): Array<IUserWithSignInFacts['signInFacts']> {
	return page.items.map((membership) => (membership.user as IUserWithSignInFacts)?.signInFacts);
}

describe('Sign-in facts on the memberships list the users page reads (platform-administration T20)', () => {
	afterEach(() => jest.restoreAllMocks());

	it('answers a request without the flag exactly as before: same options, same page, nothing else read', async () => {
		const { controller, service, factsFor, page } = world();
		const params = { relations: ['user', 'user.role'], includeEmployee: 'true' };

		const answer = await controller.findAll(params as never, params as never);

		expect(service.findUserOrganizations).toHaveBeenCalledWith(params, true);
		expect(service.findUserOrganizations.mock.calls[0][0]).toBe(params);
		expect(answer).toBe(page);
		expect(factsOf(answer)).toEqual([undefined, undefined, undefined]);
		expect(factsFor).not.toHaveBeenCalled();
	});

	it("attaches the facts to each membership's user when asked, reading the page without the flag", async () => {
		const { controller, service, factsFor } = world();
		const params = { relations: ['user'], includeSignInFacts: 'true' };

		const answer = await controller.findAll(params as never, params as never);

		expect(service.findUserOrganizations).toHaveBeenCalledWith({ relations: ['user'] }, false);
		expect(factsFor).toHaveBeenCalledWith([MARIE, ZOE]);
		expect(factsOf(answer)).toEqual([undefined, ZOE_FACTS, undefined]);
		expect(answer.items[1].user).toBeInstanceOf(User);
	});

	it('answers the memberships without facts when they cannot be read', async () => {
		const { controller, factsFor, page } = world();
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		factsFor.mockRejectedValueOnce(new Error('The facts table is locked'));
		const params = { relations: ['user'], includeSignInFacts: 'true' };

		const answer = await controller.findAll(params as never, params as never);

		expect(factsFor).toHaveBeenCalledTimes(1);
		expect(answer).toBe(page);
		expect(factsOf(answer)).toEqual([undefined, undefined, undefined]);
	});

	it('gives no facts to a member without ORG_USERS_VIEW, who still reads the memberships as before', async () => {
		const { controller, factsFor, page } = world({ permissions: [] });
		const params = { relations: ['user'], includeSignInFacts: 'true' };

		const answer = await controller.findAll(params as never, params as never);

		expect(answer).toBe(page);
		expect(factsOf(answer)).toEqual([undefined, undefined, undefined]);
		expect(factsFor).not.toHaveBeenCalled();
	});

	it('answers as before when no facts source is bound', async () => {
		const { controller, page } = world({ source: false });
		const params = { relations: ['user'], includeSignInFacts: 'true' };

		const answer = await controller.findAll(params as never, params as never);

		expect(answer).toBe(page);
		expect(factsOf(answer)).toEqual([undefined, undefined, undefined]);
	});
});
