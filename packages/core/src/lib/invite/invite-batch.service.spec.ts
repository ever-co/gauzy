/**
 * This import must stay FIRST, before any import that pulls a core service: the entity graph has to finish
 * initializing before anything applies the custom validators. See invite-accept.security.spec.ts.
 */
import '../core/entities/internal';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { FindOperator } from 'typeorm';
import { InviteAddressOutcomeEnum, InviteStatusEnum, InvitationTypeEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { InviteBatchService } from './invite-batch.service';
import { InviteService } from './invite.service';

const TENANT = 'tenant-acme';
const ACME = 'organization-acme';
const EMPLOYEE_ROLE = 'role-employee';
const PROFILE = 'profile-support';
const TEAM_A = 'team-a';
const TEAM_B = 'team-b';
const FUTURE = new Date(Date.now() + 7 * 24 * 3600 * 1000);
const PAST = new Date(Date.now() - 24 * 3600 * 1000);

interface IStore {
	users?: { id: string; email: string }[];
	memberships?: { userId: string }[];
	teamRows?: { organizationTeamId: string; employee: { userId: string } }[];
	invites?: {
		id: string;
		email: string;
		status: InviteStatusEnum;
		expireDate: Date | null;
		teams: { id: string }[];
	}[];
}

/** The part of a bulk invitation the stubs read. */
interface IBatchInput {
	emailIds: string[];
	roleId?: string;
	teamIds?: string[];
}

function build(store: IStore = {}, accessProfiles?: { roleIdOf: jest.Mock }) {
	jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);

	const inviteService = {
		assertMayInvite: jest.fn(async (_input: IBatchInput) => undefined),
		createBulk: jest.fn(async (input: IBatchInput) => {
			const items = input.emailIds.map((email) => ({ id: `invite-to-${email}`, email }));
			return { items, total: items.length, ignored: 0 };
		}),
		typeOrmUserRepository: { find: jest.fn(async () => store.users ?? []) },
		typeOrmOrganizationTeamEmployeeRepository: { find: jest.fn(async () => store.teamRows ?? []) },
		typeOrmInviteRepository: {
			find: jest.fn(async () => store.invites ?? []),
			update: jest.fn(async (where: { id: FindOperator<string>; status: InviteStatusEnum }, changes: object) => {
				const ids = where.id.value as unknown as string[];
				const hit = (store.invites ?? []).filter((invite) => {
					const isNamed = ids.includes(invite.id);
					return isNamed && invite.status === where.status;
				});
				hit.forEach((invite) => Object.assign(invite, changes));
				return { affected: hit.length };
			})
		}
	};
	const userOrganizationService = {
		typeOrmUserOrganizationRepository: { find: jest.fn(async () => store.memberships ?? []) }
	};
	const service = new InviteBatchService(
		inviteService as unknown as InviteService,
		userOrganizationService as any,
		accessProfiles
	);
	return { service, inviteService, userOrganizationService };
}

function batch(body: Record<string, unknown>) {
	return {
		emailIds: [],
		roleId: EMPLOYEE_ROLE,
		inviteType: InvitationTypeEnum.EMPLOYEE,
		startedWorkOn: null,
		organizationId: ACME,
		tenantId: TENANT,
		...body
	} as any;
}

describe('InviteBatchService', () => {
	afterEach(() => jest.restoreAllMocks());

	it('answers a mixed batch address by address and sends only to the addresses that need it', async () => {
		const { service, inviteService } = build({
			users: [
				{ id: 'user-leon', email: 'Leon@example.com' },
				{ id: 'user-nadia', email: 'nadia@example.com' }
			],
			memberships: [{ userId: 'user-leon' }],
			invites: [
				{
					id: 'invite-nadia',
					email: 'nadia@example.com',
					status: InviteStatusEnum.INVITED,
					expireDate: FUTURE,
					teams: []
				},
				{
					id: 'invite-sofia-lapsed',
					email: 'sofia@example.com',
					status: InviteStatusEnum.INVITED,
					expireDate: PAST,
					teams: []
				}
			]
		});

		const output = await service.send(
			batch({
				emailIds: ['marie@example.com'],
				addressFile:
					'Email\nleon@example.com\nnot-an-address\nNadia@example.com\nMARIE@example.com\nsofia@example.com'
			}),
			'en' as any
		);

		expect(inviteService.createBulk).toHaveBeenCalledTimes(1);
		expect(inviteService.createBulk.mock.calls[0][0].emailIds).toEqual(['marie@example.com', 'sofia@example.com']);
		expect(output.results).toEqual([
			{
				email: 'marie@example.com',
				outcome: InviteAddressOutcomeEnum.SENT,
				inviteId: 'invite-to-marie@example.com'
			},
			{ email: 'leon@example.com', outcome: InviteAddressOutcomeEnum.MEMBER },
			{ email: 'not-an-address', outcome: InviteAddressOutcomeEnum.INVALID },
			{ email: 'Nadia@example.com', outcome: InviteAddressOutcomeEnum.ALREADY_INVITED, inviteId: 'invite-nadia' },
			{
				email: 'sofia@example.com',
				outcome: InviteAddressOutcomeEnum.SENT,
				inviteId: 'invite-to-sofia@example.com'
			}
		]);
		expect(output.total).toBe(2);
		expect(output.items).toHaveLength(2);
		expect(output.ignored).toBe(3);
	});

	it('counts a member of a team batch only when they are in every team, and an invitation only when it names one of them', async () => {
		const { service, inviteService } = build({
			users: [
				{ id: 'user-leon', email: 'leon@example.com' },
				{ id: 'user-marie', email: 'marie@example.com' }
			],
			memberships: [{ userId: 'user-leon' }, { userId: 'user-marie' }],
			teamRows: [
				{ organizationTeamId: TEAM_A, employee: { userId: 'user-leon' } },
				{ organizationTeamId: TEAM_B, employee: { userId: 'user-leon' } },
				{ organizationTeamId: TEAM_A, employee: { userId: 'user-marie' } }
			],
			invites: [
				{
					id: 'invite-nadia',
					email: 'nadia@example.com',
					status: InviteStatusEnum.INVITED,
					expireDate: null,
					teams: [{ id: TEAM_B }]
				},
				{
					id: 'invite-sofia',
					email: 'sofia@example.com',
					status: InviteStatusEnum.INVITED,
					expireDate: null,
					teams: [{ id: 'team-other' }]
				}
			]
		});

		const output = await service.send(
			batch({
				inviteType: InvitationTypeEnum.TEAM,
				teamIds: [TEAM_A, TEAM_B],
				emailIds: ['leon@example.com', 'marie@example.com', 'nadia@example.com', 'sofia@example.com'],
				reportPerAddress: true
			}),
			'en' as any
		);

		expect(output.results.map((result) => result.outcome)).toEqual([
			InviteAddressOutcomeEnum.MEMBER,
			InviteAddressOutcomeEnum.SENT,
			InviteAddressOutcomeEnum.ALREADY_INVITED,
			InviteAddressOutcomeEnum.SENT
		]);
		expect(inviteService.createBulk.mock.calls[0][0].emailIds).toEqual(['marie@example.com', 'sofia@example.com']);
	});

	it('grants the role of the access profile, checked as a role named in the request', async () => {
		const accessProfiles = { roleIdOf: jest.fn(async () => EMPLOYEE_ROLE) };
		const { service, inviteService } = build({}, accessProfiles);

		await service.send(
			batch({ roleId: undefined, accessProfileId: PROFILE, emailIds: ['marie@example.com'] }),
			'en' as any
		);

		expect(accessProfiles.roleIdOf).toHaveBeenCalledWith(PROFILE);
		expect(inviteService.assertMayInvite.mock.calls[0][0].roleId).toBe(EMPLOYEE_ROLE);
		expect(inviteService.createBulk.mock.calls[0][0].roleId).toBe(EMPLOYEE_ROLE);
	});

	it('refuses an access profile it cannot read, one with no role, or one beside another role', async () => {
		const unbound = build().service;
		await expect(
			unbound.send(batch({ accessProfileId: PROFILE, emailIds: ['marie@example.com'] }), 'en' as any)
		).rejects.toBeInstanceOf(BadRequestException);

		const noRole = build({}, { roleIdOf: jest.fn(async () => null) });
		await expect(
			noRole.service.send(batch({ accessProfileId: PROFILE, emailIds: ['marie@example.com'] }), 'en' as any)
		).rejects.toBeInstanceOf(BadRequestException);
		expect(noRole.inviteService.assertMayInvite).not.toHaveBeenCalled();

		const otherRole = build({}, { roleIdOf: jest.fn(async () => 'role-viewer') });
		await expect(
			otherRole.service.send(
				batch({ accessProfileId: PROFILE, roleId: EMPLOYEE_ROLE, emailIds: ['marie@example.com'] }),
				'en' as any
			)
		).rejects.toBeInstanceOf(BadRequestException);
		expect(otherRole.inviteService.createBulk).not.toHaveBeenCalled();
	});

	it('reads nothing about the addresses of a batch the caller may not send', async () => {
		const { service, inviteService, userOrganizationService } = build();
		inviteService.assertMayInvite.mockRejectedValueOnce(new ForbiddenException());

		await expect(service.send(batch({ addressFile: 'marie@example.com' }), 'en' as any)).rejects.toBeInstanceOf(
			ForbiddenException
		);

		expect(inviteService.typeOrmUserRepository.find).not.toHaveBeenCalled();
		expect(inviteService.typeOrmInviteRepository.find).not.toHaveBeenCalled();
		expect(userOrganizationService.typeOrmUserOrganizationRepository.find).not.toHaveBeenCalled();
		expect(inviteService.createBulk).not.toHaveBeenCalled();
	});

	it('answers as a member a person createBulk skipped because they are in every team, without a membership', async () => {
		const { service, inviteService } = build({
			users: [{ id: 'user-marie', email: 'marie@example.com' }],
			memberships: [],
			teamRows: [
				{ organizationTeamId: TEAM_A, employee: { userId: 'user-marie' } },
				{ organizationTeamId: TEAM_B, employee: { userId: 'user-marie' } }
			]
		});
		inviteService.createBulk.mockImplementationOnce(async () => ({ items: [], total: 0, ignored: 2 }));

		const output = await service.send(
			batch({
				inviteType: InvitationTypeEnum.TEAM,
				teamIds: [TEAM_A, TEAM_B],
				emailIds: ['marie@example.com', 'nadia@example.com'],
				reportPerAddress: true
			}),
			'en' as any
		);

		expect(inviteService.createBulk.mock.calls[0][0].emailIds).toEqual(['marie@example.com', 'nadia@example.com']);
		expect(output.results).toEqual([
			{ email: 'marie@example.com', outcome: InviteAddressOutcomeEnum.MEMBER },
			{ email: 'nadia@example.com', outcome: InviteAddressOutcomeEnum.ALREADY_INVITED }
		]);
	});

	it('marks expired a lapsed invitation of the same team and sends a new one, which createBulk alone would skip', async () => {
		const store: IStore = {
			invites: [
				{
					id: 'invite-marie-lapsed',
					email: 'marie@example.com',
					status: InviteStatusEnum.INVITED,
					expireDate: PAST,
					teams: [{ id: TEAM_A }]
				},
				{
					id: 'invite-leon-open',
					email: 'leon@example.com',
					status: InviteStatusEnum.INVITED,
					expireDate: FUTURE,
					teams: [{ id: TEAM_A }]
				}
			]
		};
		const { service, inviteService } = build(store);
		// As createBulk judges it: an invitation still pending for one of the teams covers the address, lapsed or not.
		inviteService.createBulk.mockImplementationOnce(async (input: IBatchInput) => {
			const isCovered = (email: string) =>
				store.invites.some((invite) => {
					const isPending = invite.email === email && invite.status === InviteStatusEnum.INVITED;
					return isPending && invite.teams.some((team) => input.teamIds.includes(team.id));
				});
			const sendable = input.emailIds.filter((email) => !isCovered(email));
			const items = sendable.map((email) => ({ id: `invite-to-${email}`, email }));
			return { items, total: items.length, ignored: input.emailIds.length - items.length };
		});

		const output = await service.send(
			batch({
				inviteType: InvitationTypeEnum.TEAM,
				teamIds: [TEAM_A],
				emailIds: ['marie@example.com', 'leon@example.com'],
				reportPerAddress: true
			}),
			'en' as any
		);

		expect(output.results).toEqual([
			{
				email: 'marie@example.com',
				outcome: InviteAddressOutcomeEnum.SENT,
				inviteId: 'invite-to-marie@example.com'
			},
			{
				email: 'leon@example.com',
				outcome: InviteAddressOutcomeEnum.ALREADY_INVITED,
				inviteId: 'invite-leon-open'
			}
		]);
		expect(store.invites.map((invite) => [invite.id, invite.status])).toEqual([
			['invite-marie-lapsed', InviteStatusEnum.EXPIRED],
			['invite-leon-open', InviteStatusEnum.INVITED]
		]);
	});

	it('refuses a batch with no address, and sends nothing when no address needs it', async () => {
		const empty = build();
		await expect(empty.service.send(batch({ addressFile: 'Email\n' }), 'en' as any)).rejects.toBeInstanceOf(
			BadRequestException
		);

		const { service, inviteService } = build();
		const output = await service.send(batch({ addressFile: 'Email\nnot-an-address' }), 'en' as any);

		expect(inviteService.createBulk).not.toHaveBeenCalled();
		expect(output).toEqual({
			items: [],
			total: 0,
			ignored: 1,
			results: [{ email: 'not-an-address', outcome: InviteAddressOutcomeEnum.INVALID }]
		});
	});
});
