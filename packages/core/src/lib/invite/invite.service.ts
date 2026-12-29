import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { JwtPayload } from 'jsonwebtoken';
import {
	And,
	DeleteResult,
	Equal,
	FindManyOptions,
	FindOperator,
	FindOptionsWhere,
	In,
	IsNull,
	LessThan,
	MoreThanOrEqual,
	Raw,
	SelectQueryBuilder,
	UpdateResult
} from 'typeorm';
import { addDays } from 'date-fns';
import { pick } from 'underscore';
import { ConfigService } from '@gauzy/config';
import { DEFAULT_INVITE_EXPIRY_PERIOD } from '@gauzy/constants';
import {
	canInviteWithRole,
	ICreateEmailInvitesInput,
	ICreateEmailInvitesOutput,
	InviteStatusEnum,
	IUser,
	ICreateOrganizationContactInviteInput,
	RolesEnum,
	LanguagesEnum,
	IOrganization,
	IEmployee,
	IRole,
	InvitationExpirationEnum,
	IInvite,
	InvitationTypeEnum,
	IOrganizationTeam,
	IOrganizationProject,
	IOrganizationDepartment,
	IOrganizationContact,
	IInviteResendInput,
	InviteActionEnum,
	IUserRegistrationInput,
	IPagination,
	ID,
	PermissionsEnum
} from '@gauzy/contracts';
import { IAppIntegrationConfig } from '@gauzy/common';
import { generateAlphaNumericCode, isEmpty, isNotEmpty } from '@gauzy/utils';
import { BaseQueryDTO, TenantAwareCrudService } from './../core/crud';
import { RequestContext } from './../core/context';
import { assertFirstPartyRequest } from '../auth/oauth-app-first-party';
import { holdsProvenAddress } from '../auth/proven-address';
import { runOutsideOrganizationBoundary } from './../core/crud/organization-boundary';
import { signPurposeToken, TokenPurposeEnum, verifyPurposeToken } from '../auth/purpose-token';
import {
	allowedEmailLink,
	emailLinkOrigin,
	warnRejectedEmailLink,
	withAllowedEmailLinks
} from '../auth/email-link-origin';
import {
	LegacyFindOneOptions,
	MultiORMEnum,
	freshTimestamp,
	getArrayIntersection,
	parseTypeORMFindToMikroOrm,
	resolveRequestedPage,
	retryQuery
} from './../core/utils';
import { LIKE_OPERATOR } from './../core/util';
import { EmailService } from './../email-send/email.service';
import { UserService } from '../user/user.service';
import { RoleService } from './../role/role.service';
import { extractRoleIds } from '../user/role-assignment.helper';
import { OrganizationService } from './../organization/organization.service';
import { OrganizationTeamService } from './../organization-team/organization-team.service';
import { OrganizationDepartmentService } from './../organization-department/organization-department.service';
import { OrganizationContactService } from './../organization-contact/organization-contact.service';
import { OrganizationProjectService } from './../organization-project/organization-project.service';
import { AuthService } from './../auth/auth.service';
import { UserOrganizationService } from './../user-organization/user-organization.services';
import { TypeOrmUserRepository } from '../user/repository/type-orm-user.repository';
import { MikroOrmUserRepository } from '../user/repository/mikro-orm-user.repository';
import { TypeOrmEmployeeRepository } from '../employee/repository/type-orm-employee.repository';
import { MikroOrmEmployeeRepository } from '../employee/repository/mikro-orm-employee.repository';
import { TypeOrmOrganizationTeamEmployeeRepository } from '../organization-team-employee/repository/type-orm-organization-team-employee.repository';
import { MikroOrmOrganizationTeamEmployeeRepository } from '../organization-team-employee/repository/mikro-orm-organization-team-employee.repository';
import { teamManagerMembershipWhere } from '../organization-team-employee/team-manager-membership';
import {
	CallerTeamMembership,
	TeamManagerColumns,
	teamManagerColumnsOfInvite,
	teamsOutOfManagerReach
} from './invite-team-manager';
import { TypeOrmInviteRepository } from './repository/type-orm-invite.repository';
import { MikroOrmInviteRepository } from './repository/mikro-orm-invite.repository';
import { Invite } from './invite.entity';
import { mayIssueInviteRole, withholdTokensNotIssuable } from './invite-role-issuer';
import { InviteAcceptCommand } from './commands';
import { UnconfirmedAddressException } from './unconfirmed-address';
import { inviteClaimWhere, inviteRejectWhere, inviteReleaseWhere } from '../shared/single-use/claim-criteria';

/**
 * The grants that reach the invitations of every team of the organization. Without one of them, a caller handles the
 * invitations of the teams they manage, and the invitations of no team.
 */
const ORGANIZATION_WIDE_INVITE_GRANTS: PermissionsEnum[] = [
	PermissionsEnum.ALL_ORG_VIEW,
	PermissionsEnum.ALL_ORG_EDIT,
	PermissionsEnum.CHANGE_SELECTED_EMPLOYEE
];

/**
 * The teams a register request names, read as its `teams` filter reads them: one id, or a list of ids.
 *
 * @param teamIds - The `teams` filter of the request, or its `id`.
 * @returns The ids, or undefined when the request names no team.
 */
function requestedTeamIdsOf(teamIds: unknown): ID[] | undefined {
	if (!isNotEmpty(teamIds)) {
		return undefined;
	}
	if (Array.isArray(teamIds)) {
		return teamIds;
	}
	return [teamIds as ID];
}

/**
 * The condition on a team's id that keeps the teams named, or no condition when none is named.
 *
 * @param teamIds - The teams named, if any.
 */
function teamIdsWhere(teamIds?: ID[]): { id?: FindOperator<ID> } {
	if (!teamIds) {
		return {};
	}
	return { id: In(teamIds) };
}

/**
 * The conditions on a team under which the caller's employee manages it as a member, or none without an employee.
 *
 * @param employeeId - The caller's employee, if any.
 * @param teamFilter - The condition on the team's id.
 */
function managerMembershipsOf(employeeId: ID | null, teamFilter: { id?: FindOperator<ID> }) {
	if (!employeeId) {
		return [];
	}
	const managerMemberships = teamManagerMembershipWhere({ employeeId });
	return managerMemberships.map((members) => ({ ...teamFilter, members }));
}

/**
 * The condition on a team under which the caller created it, or none without a caller: the connection drops an
 * undefined `createdByUserId`, and the read would then match every team.
 *
 * @param userId - The caller, if any.
 * @param teamFilter - The condition on the team's id.
 */
function teamsCreatedBy(userId: ID | null, teamFilter: { id?: FindOperator<ID> }) {
	if (!userId) {
		return [];
	}
	return [{ ...teamFilter, createdByUserId: userId }];
}

/** The refusal of an invitation into a team the caller does not manage. */
const INVITE_INTO_UNMANAGED_TEAM = 'You can only invite people into the teams you manage.';

/** The refusal of a resend or a delete of an invitation that names a team the caller does not manage. */
const HANDLE_INVITATION_OF_UNMANAGED_TEAM = 'You can only handle the invitations of the teams you manage.';

/** The refusal of an invitation that makes its invitees managers of a team the caller may not make managers of. */
const INVITE_MANAGER_OF_UNMANAGED_TEAM = 'You can only invite managers into the teams whose members you manage.';

/** The pivot of `Invite.teams` as TypeORM maps it: its table, the name it is read under, and its two columns, quoted. */
interface IInviteTeamsPivot {
	table: string;
	alias: string;
	inviteColumn: string;
	teamColumn: string;
}

/** The name the register reads the pivot under, apart from the aliases TypeORM gives the joins that load the teams. */
const INVITE_TEAMS_PIVOT_ALIAS = 'invite_teams_reach';

/**
 * On TypeORM, the invitations a row of the pivot links to one of the given teams. The pivot is read in a subquery, so
 * the join that loads an invitation's teams is left alone and an invitation of several teams keeps all of them.
 *
 * @param pivot - The pivot of `Invite.teams`.
 * @param teamIds - The teams, at least one.
 */
function linkedToOneOf(pivot: IInviteTeamsPivot, teamIds: ID[]): FindOperator<ID> {
	const { table, alias, inviteColumn, teamColumn } = pivot;
	const subquery = `SELECT ${alias}.${inviteColumn} FROM ${table} ${alias} WHERE ${alias}.${teamColumn} IN (:...inviteTeamsInReach)`;
	return Raw((inviteId: string) => `${inviteId} IN (${subquery})`, { inviteTeamsInReach: teamIds });
}

/**
 * On TypeORM, the invitations no row of the pivot links to a team. A soft-deleted team keeps its row: it can be
 * recovered with its invitations, which are not invitations of no team.
 *
 * @param pivot - The pivot of `Invite.teams`.
 */
function linkedToNoTeam(pivot: IInviteTeamsPivot): FindOperator<ID> {
	const { table, alias, inviteColumn } = pivot;
	return Raw(
		(inviteId: string) =>
			`NOT EXISTS (SELECT 1 FROM ${table} ${alias} WHERE ${alias}.${inviteColumn} = ${inviteId})`
	);
}

/**
 * The condition on an invitation's id that keeps it in reach and, when the request names an invitation, that one:
 * the request's own `id` stays beside the reach. A requested `id` that is neither an id nor a condition matches nothing.
 *
 * @param requestedId - The `id` the request names, if any.
 * @param reach - The condition that keeps an invitation in reach.
 */
function idInReach(requestedId: unknown, reach: FindOperator<ID>): FindOperator<ID> {
	if (requestedId === undefined) {
		return reach;
	}
	if (requestedId instanceof FindOperator) {
		return And(requestedId, reach);
	}
	if (typeof requestedId === 'string') {
		return And(Equal(requestedId), reach);
	}
	return In([]);
}

/**
 * Whether a listed invitation carries a credential that accepts it: its token, or its code.
 *
 * @param invite - A listed invitation.
 */
function carriesAcceptCredential(invite: IInvite): boolean {
	const hasToken = isNotEmpty(invite.token);
	const hasCode = isNotEmpty(invite.code);
	return hasToken || hasCode;
}

/**
 * Whether a listed invitation makes its invitee a team manager and still carries a credential that accepts it.
 *
 * @param invite - A listed invitation.
 */
function isManagerInviteWithCredential(invite: IInvite): boolean {
	const makesTeamManager = invite.isTeamManager === true;
	return makesTeamManager && carriesAcceptCredential(invite);
}

/**
 * On MikroORM, a condition on an invitation's teams stated with a collection operator (`$some`, `$none`), which
 * MikroORM reads in a subquery of its own. TypeORM's types do not name these operators; the CRUD base hands them to
 * MikroORM as they are.
 *
 * @param teams - The condition on the teams.
 */
function mikroOrmTeamsWhere(teams: Record<string, unknown>): FindOptionsWhere<Invite> {
	return { teams } as unknown as FindOptionsWhere<Invite>;
}

/** What a bulk invitation grants, read and checked before any invitation is written. */
interface IInvitationGrant {
	projects: IOrganizationProject[];
	departments: IOrganizationDepartment[];
	organizationContacts: IOrganizationContact[];
	organizationTeams: IOrganizationTeam[];
	invitedByUserId: ID;
	invitedByUser: IUser;
	role: IRole;
	isTeamManager: boolean;
	organization: IOrganization;
}

@Injectable()
export class InviteService extends TenantAwareCrudService<Invite> {
	private readonly logger = new Logger(InviteService.name);

	constructor(
		readonly typeOrmInviteRepository: TypeOrmInviteRepository,
		readonly mikroOrmInviteRepository: MikroOrmInviteRepository,
		readonly typeOrmUserRepository: TypeOrmUserRepository,
		readonly mikroOrmUserRepository: MikroOrmUserRepository,
		readonly typeOrmEmployeeRepository: TypeOrmEmployeeRepository,
		readonly mikroOrmEmployeeRepository: MikroOrmEmployeeRepository,
		readonly typeOrmOrganizationTeamEmployeeRepository: TypeOrmOrganizationTeamEmployeeRepository,
		readonly mikroOrmOrganizationTeamEmployeeRepository: MikroOrmOrganizationTeamEmployeeRepository,
		private readonly configService: ConfigService,
		private readonly emailService: EmailService,
		private readonly organizationContactService: OrganizationContactService,
		private readonly organizationDepartmentService: OrganizationDepartmentService,
		private readonly organizationProjectService: OrganizationProjectService,
		private readonly organizationService: OrganizationService,
		private readonly organizationTeamService: OrganizationTeamService,
		private readonly roleService: RoleService,
		private readonly userService: UserService,
		private readonly authService: AuthService,
		private readonly commandBus: CommandBus,
		private readonly userOrganizationService: UserOrganizationService
	) {
		super(typeOrmInviteRepository, mikroOrmInviteRepository);
	}

	/**
	 * Fetches organization-related data in parallel.
	 *
	 * @param projectIds - An array of project IDs.
	 * @param departmentIds - An array of department IDs.
	 * @param organizationContactIds - An array of organization contact IDs.
	 * @param teamIds - An array of team IDs.
	 * @param organizationId - The current organization ID.
	 * @param tenantId - The current tenant ID.
	 * @returns An object containing projects, departments, organizationContacts, and organizationTeams.
	 */
	async fetchInvitesRelations(
		projectIds: ID[] | undefined,
		departmentIds: ID[] | undefined,
		organizationContactIds: ID[] | undefined,
		teamIds: ID[] | undefined,
		organizationId: ID,
		tenantId: ID
	): Promise<{
		projects: any[];
		departments: any[];
		organizationContacts: any[];
		organizationTeams: any[];
	}> {
		const [projects, departments, organizationContacts, organizationTeams] = await Promise.all([
			retryQuery(() =>
				this.organizationProjectService.find({
					where: { id: In(projectIds ?? []), organizationId, tenantId }
				})
			),
			retryQuery(() =>
				this.organizationDepartmentService.find({
					where: { id: In(departmentIds ?? []), organizationId, tenantId }
				})
			),
			retryQuery(() =>
				this.organizationContactService.find({
					where: { id: In(organizationContactIds ?? []), organizationId, tenantId }
				})
			),
			retryQuery(() =>
				this.organizationTeamService.find({
					where: { id: In(teamIds ?? []), organizationId, tenantId }
				})
			)
		]);

		return { projects, departments, organizationContacts, organizationTeams };
	}

	/**
	 * Creates all invites. If an email Id already exists, this function will first delete
	 * the existing invite and then create a new row with the email address.
	 * @param emailInvites Emails Ids to send invite
	 * @param placeholderEmployeeId The member without an account a claim hands over (ever-co/ever-gauzy#11913),
	 * written with the invitations before their emails go. Never read from the request body.
	 */
	async createBulk(
		input: ICreateEmailInvitesInput,
		languageCode: LanguagesEnum,
		placeholderEmployeeId?: ID
	): Promise<ICreateEmailInvitesOutput> {
		// Issuing invitations stays with the user's own session: POST /invite/emails and `sendInvites` also admit
		// ORG_TEAM_ADD, which a third-party app's write scope reaches, and an invitation to an address the app controls
		// is an account it holds (owner decision Q12).
		assertFirstPartyRequest('Sending invitations');

		const originUrl = this.configService.get('clientBaseUrl') as string;
		const tenantId = RequestContext.currentTenantId() ?? input.tenantId;

		const {
			emailIds = [],
			teamIds = [],
			organizationId,
			startedWorkOn,
			appliedDate,
			invitationExpirationPeriod,
			fullName,
			queryParams
		} = input;

		// The invitation link carries the invite code / token; a callback on an origin this
		// deployment does not serve is dropped and the default accept link is used instead.
		const callbackUrl = this.allowedCallbackUrl(input.callbackUrl);

		const {
			projects,
			departments,
			organizationContacts,
			organizationTeams,
			invitedByUserId,
			invitedByUser,
			role,
			isTeamManager,
			organization
		} = await this.readInvitationGrant(input, tenantId);

		// Build the "where" clause based on provided conditions.
		const expireDate =
			invitationExpirationPeriod === InvitationExpirationEnum.NEVER
				? null
				: addDays(
						new Date(),
						Number(invitationExpirationPeriod ?? organization.inviteExpiryPeriod) ||
							DEFAULT_INVITE_EXPIRY_PERIOD
				  );

		// Build the overall query options.
		const queryOptions = {
			where: {
				tenantId,
				...(isNotEmpty(organizationId) && { organizationId }),
				...(isNotEmpty(emailIds) && { email: In(emailIds) })
			},
			...(isNotEmpty(teamIds) && { relations: { teams: true } })
		};

		const { items: existedInvites } = await this.findAll(queryOptions);

		let ignoreInvites = 0;
		const invites: Invite[] = [];

		for await (const email of emailIds) {
			const code = generateAlphaNumericCode();
			const token = signPurposeToken(TokenPurposeEnum.INVITE, { email, code });

			// Retrieve organization team employees for the email.
			const organizationTeamEmployees = await this.typeOrmOrganizationTeamEmployeeRepository.findBy({
				employee: { user: { email } },
				organizationTeamId: In(teamIds)
			});

			// Retrieve the IDs of the teams the user is already in.
			const alreadyInTeamIds: ID[] =
				organizationTeamEmployees.length > 0
					? organizationTeamEmployees.map((emp) => emp.organizationTeamId)
					: [];

			// Retrieve the invites that match the email and teams.
			const matchedInvites = existedInvites.filter(
				({ email: inviteEmail, teams }) =>
					inviteEmail === email && getArrayIntersection(teams?.map(({ id }) => id) ?? [], teamIds).length > 0
			);

			// Determine teams to invite.
			let teamsToInvite: IOrganizationTeam[];

			if (isNotEmpty(matchedInvites)) {
				// Check if all invites are already sent.
				const allInvitesNotSent = matchedInvites.every((invite) => invite.status !== InviteStatusEnum.INVITED);

				// Determine teams to invite.
				teamsToInvite = allInvitesNotSent
					? organizationTeams.filter((team) => !alreadyInTeamIds.includes(team.id))
					: [];

				if (isEmpty(teamsToInvite)) {
					ignoreInvites++;
					continue;
				}
			} else {
				teamsToInvite = organizationTeams;
			}

			// Create a new Invite instance with common properties.
			invites.push(
				new Invite({
					token,
					email,
					// The role that was CHECKED above — never the body `roleId`. For an EMPLOYEE inviter that
					// is the EMPLOYEE role whatever the body asked for; persisting the body value let an
					// employee issue invitations for any role, SUPER_ADMIN included (GHSA-x4mv-fhwj-g3rp).
					roleId: role.id,
					organizationId,
					tenantId,
					invitedByUserId,
					status: InviteStatusEnum.INVITED,
					inviteType: input.inviteType,
					expireDate,
					actionDate: startedWorkOn ?? appliedDate,
					code,
					fullName,
					isTeamManager,
					projects,
					teams: teamsToInvite,
					departments,
					organizationContacts,
					...(placeholderEmployeeId ? { placeholderEmployeeId } : {})
				})
			);
		}

		const items: Invite[] = await this.saveMany(invites);

		items.forEach((item: IInvite) => {
			let inviteLink: string = this.createAcceptInvitationUrl(originUrl, item.email, item.token);

			if (input.inviteType === InvitationTypeEnum.TEAM && callbackUrl) {
				// Convert query params object to string
				const queryParamsString = this.buildQueryString({
					email: item.email,
					code: item.code
				});
				inviteLink = [callbackUrl, queryParamsString].filter(Boolean).join('?'); // Combine current URL with updated query params
			} else if (callbackUrl && queryParams) {
				// Build custom query params from invite properties
				const queryParamsObject = Object.entries(queryParams).reduce((acc, [key, value]) => {
					const propertyValue = item[value];
					if (typeof propertyValue !== 'undefined') {
						if (
							typeof propertyValue === 'string' ||
							typeof propertyValue === 'number' ||
							typeof propertyValue === 'boolean'
						) {
							acc[key] = String(propertyValue);
						}
					}
					return acc;
				}, {} as Record<string, string>);
				const queryParamsString = this.buildQueryString(queryParamsObject);
				inviteLink = [callbackUrl, queryParamsString].filter(Boolean).join('?');
			}

			switch (input.inviteType) {
				case InvitationTypeEnum.USER:
					this.emailService.inviteUser({
						email: item.email,
						role: role.name,
						organization,
						registerUrl: inviteLink,
						originUrl,
						languageCode,
						invitedByUser
					});
					break;

				case InvitationTypeEnum.EMPLOYEE:
				case InvitationTypeEnum.CANDIDATE:
					this.emailService.inviteEmployee({
						email: item.email,
						registerUrl: inviteLink,
						organizationContacts,
						departments,
						originUrl,
						organization,
						languageCode,
						invitedByUser
					});
					break;

				case InvitationTypeEnum.TEAM:
					this.emailService.inviteTeamMember({
						email: item.email,
						teams: item.teams.map((team: IOrganizationTeam) => team.name).join(', '),
						languageCode,
						invitedByUser,
						organization,
						inviteCode: item.code,
						inviteLink,
						originUrl
					});
					break;

				default:
					throw new Error(`Unknown invitation type: ${input.inviteType}`);
			}
		});

		return { items, total: items.length, ignored: ignoreInvites };
	}

	/**
	 * Refuses a bulk invitation the caller may not send, with the checks `createBulk` runs, and sends nothing.
	 *
	 * @param input The bulk invitation.
	 */
	async assertMayInvite(input: ICreateEmailInvitesInput): Promise<void> {
		assertFirstPartyRequest('Sending invitations');

		const tenantId = RequestContext.currentTenantId() ?? input.tenantId;
		await this.readInvitationGrant(input, tenantId);
	}

	/**
	 * Reads what a bulk invitation grants (its role, teams, projects, departments and contacts) and refuses it when
	 * the inviter may not grant it.
	 *
	 * @param input The bulk invitation.
	 * @param tenantId The tenant the invitations are sent in.
	 */
	private async readInvitationGrant(input: ICreateEmailInvitesInput, tenantId: ID): Promise<IInvitationGrant> {
		const {
			projectIds = [],
			organizationContactIds = [],
			departmentIds = [],
			teamIds = [],
			organizationId
		} = input;

		/**
		 * Fetch organization-related data in parallel.
		 */
		const { projects, departments, organizationContacts, organizationTeams } = await this.fetchInvitesRelations(
			projectIds,
			departmentIds,
			organizationContactIds,
			teamIds,
			organizationId,
			tenantId
		);

		/**
		 * Retrieve the invited user and organization.
		 */
		const invitedByUserId = RequestContext.currentUserId();
		const invitedByUser: IUser = await this.userService.findOneByIdString(invitedByUserId, {
			relations: { role: true }
		});

		// The role the body asks for, read in every form it can carry it (`roleId`, `role` as an id
		// string or `{ id }`). Validated BEFORE the inviter's own role is looked at, so a malformed or
		// self-contradicting payload is refused for every caller.
		// `extractRoleIds` itself throws on a role key that is present but references nothing.
		const requestedRoleIds = extractRoleIds(input);
		if (requestedRoleIds.length > 1) {
			throw new BadRequestException('The role and roleId fields must reference the same role.');
		}

		// The inviter's role as stored, not as the token last saw it.
		const inviterRole: IRole | undefined = invitedByUser?.role;

		// Invited Role
		let role: IRole;

		if (requestedRoleIds.length === 1) {
			role = await this.roleService.findOneByIdString(requestedRoleIds[0]);
		} else if (inviterRole?.name === RolesEnum.EMPLOYEE) {
			// An employee who names no role invites an employee, as before (Ever Teams sends no role for them).
			role = inviterRole;
		} else {
			// An invitation cannot be issued for no role at all (GHSA-x4mv-fhwj-g3rp).
			throw new BadRequestException('Exactly one valid role must be specified for the invitation.');
		}

		// An inviter grants only their own level or lower: only an ADMIN or SUPER_ADMIN invites an ADMIN,
		// and only a SUPER_ADMIN invites a SUPER_ADMIN.
		if (!canInviteWithRole(inviterRole?.name, role?.name)) {
			throw new ForbiddenException('You cannot invite a user with a role above your own.');
		}

		// Accepting adds the invitee to every team of the invitation, which only the managers of those teams decide.
		await this.assertManagesEveryTeam(organizationTeams, INVITE_INTO_UNMANAGED_TEAM);

		// An invitation of no team has no team to manage: it is sent as a plain one.
		const isTeamManager = input.isTeamManager === true && isNotEmpty(organizationTeams);
		if (isTeamManager) {
			await this.assertMayInviteTeamManagers(organizationTeams);
		}

		// Invited Organization
		const organization: IOrganization = await this.organizationService.findOneByIdString(organizationId);

		return {
			projects,
			departments,
			organizationContacts,
			organizationTeams,
			invitedByUserId,
			invitedByUser,
			role,
			isTeamManager,
			organization
		};
	}

	/**
	 * The caller's `callbackUrl` when its origin is one this deployment serves (see
	 * `auth/email-link-origin.ts`), otherwise undefined, so that the invitation uses the default
	 * accept link. The invitation email is a genuine one and its link carries the invite code or token,
	 * so it may only lead to one of the deployment's own front ends.
	 *
	 * @param callbackUrl The callback the caller asked for, if any.
	 */
	private allowedCallbackUrl(callbackUrl?: string): string | undefined {
		if (!callbackUrl) {
			return undefined;
		}
		const allowed = allowedEmailLink(callbackUrl);
		if (!allowed) {
			warnRejectedEmailLink(this.logger, 'the invitation email (the default accept link is used)')(
				'callbackUrl',
				emailLinkOrigin(callbackUrl)
			);
			return undefined;
		}
		return allowed;
	}

	/**
	 * Generates the register URL for accepting invites.
	 * @param origin - The base URL.
	 * @param email - The email of the invitee.
	 * @param token - The token for the invite.
	 * @returns The full URL with query parameters.
	 */
	private createAcceptInvitationUrl(origin: string, email: string, token: string): string {
		const acceptInviteUrl = `${origin}/#/auth/accept-invite`;
		const queryParamsString = this.buildQueryString({ email, token });
		return [acceptInviteUrl, queryParamsString].filter(Boolean).join('?'); // Combine current URL with updated query params
	}

	/**
	 * Creates a query parameters string from an object of query parameters.
	 * @param queryParams An object containing query parameters.
	 * @returns A string representation of the query parameters.
	 */
	private buildQueryString(queryParams: { [key: string]: string | string[] | boolean }): string {
		return Object.keys(queryParams)
			.map((key) => {
				const value = queryParams[key];
				if (Array.isArray(value)) {
					return value.map((v) => `${encodeURIComponent(key)}=${encodeURIComponent(v)}`).join('&');
				} else {
					return `${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
				}
			})
			.join('&');
	}

	/**
	 * Generates an invite code and a secure JWT token for email-based invites.
	 *
	 * @param {string} email - The email address for which the invite code and token are generated.
	 * @returns {{ code: string; token: string }} - An object containing the invite code and JWT token.
	 */
	private generateInviteCodeAndToken(email: string): { code: string; token: string } {
		// Generate a unique invite code
		const code = generateAlphaNumericCode();

		// Generate a JWT token containing the email and invite code
		const token = signPurposeToken(TokenPurposeEnum.INVITE, { email, code });

		return { code, token };
	}

	async resendEmail(input: IInviteResendInput, languageCode: LanguagesEnum) {
		const originUrl = this.configService.get('clientBaseUrl') as string;
		const { inviteId, inviteType } = input;
		// Same rule as createBulk: only a callback on an origin this deployment serves.
		const callbackUrl = this.allowedCallbackUrl(input.callbackUrl);

		// Retrieve the invite
		const invite: IInvite = await this.findOneByIdString(inviteId, {
			relations: {
				organization: true,
				role: true,
				teams: true
			}
		});
		if (!invite) {
			throw Error('Invite does not exist');
		}

		/**
		 * Invited by the user, read with the role as stored: the role `createBulk` ranks an inviter by.
		 */
		const invitedByUserId = RequestContext.currentUserId();
		const invitedByUser: IUser = await this.userService.findOneByIdString(invitedByUserId, {
			relations: { role: true }
		});

		// A resend mints a new token for the invitation's role: only a caller who may issue that role resends it.
		if (!mayIssueInviteRole(invitedByUser?.role?.name, invite.role?.name)) {
			throw new ForbiddenException('You cannot resend an invitation for this role.');
		}

		// A resend mints a new token for every team of the invitation, so it takes a manager of them all, as sending does.
		if (this.isConfinedToManagedTeams()) {
			const teamsOfInvitation = await this.findTeamsOfInvitation(inviteId);
			if (!teamsOfInvitation) {
				throw new ForbiddenException(HANDLE_INVITATION_OF_UNMANAGED_TEAM);
			}
			await this.assertManagesEveryTeam(teamsOfInvitation, HANDLE_INVITATION_OF_UNMANAGED_TEAM);
		}

		// A resend mints a new token for an invitation that makes its invitee a manager, so it takes a caller who may send it.
		// Its deleted teams count too: a team restored before the invitee accepts takes the grant.
		if (invite.isTeamManager) {
			const teamsOfInvitation = await this.findTeamsOfInvitation(inviteId);
			if (!teamsOfInvitation) {
				throw new ForbiddenException(INVITE_MANAGER_OF_UNMANAGED_TEAM);
			}
			await this.assertMayInviteTeamManagers(teamsOfInvitation);
		}

		// A resend opens the invitation again: one that was accepted has given its access already. Past its date it is
		// read as expired, accepted or not (see `InviteSubscriber`), and no acceptance takes it even when resent.
		const alreadyAccepted = new BadRequestException('This invitation has already been accepted.');
		if (invite.status === InviteStatusEnum.ACCEPTED) {
			throw alreadyAccepted;
		}

		// Invited organization
		const organization: IOrganization = invite.organization;

		const role: IRole = invite.role;
		const email: IInvite['email'] = invite.email;
		const teams: IOrganizationTeam[] = invite.teams;

		try {
			const { code, token } = this.generateInviteCodeAndToken(email);

			// Before the mail: the code it carries opens nothing when the invitation was accepted in the meantime
			const reopened = await this.reopenInvite(invite, { invitedByUserId, token, code });
			if (!reopened) {
				throw alreadyAccepted;
			}

			const registerUrl = `${originUrl}/#/auth/accept-invite?email=${encodeURIComponent(email)}&token=${token}`;
			if (inviteType === InvitationTypeEnum.USER) {
				this.emailService.inviteUser({
					email,
					role: role.name,
					organization,
					registerUrl,
					originUrl,
					languageCode,
					invitedByUser
				});
			} else if (inviteType === InvitationTypeEnum.EMPLOYEE || inviteType === InvitationTypeEnum.CANDIDATE) {
				this.emailService.inviteEmployee({
					email,
					registerUrl,
					originUrl,
					organization,
					languageCode,
					invitedByUser
				});
			} else if (inviteType === InvitationTypeEnum.TEAM) {
				let inviteLink: string;
				if (callbackUrl) {
					inviteLink = `${callbackUrl}?email=${encodeURIComponent(email)}&code=${code}`;
				} else {
					inviteLink = `${registerUrl}`;
				}
				this.emailService.inviteTeamMember({
					email: email,
					inviteCode: code,
					teams: teams.map((team: IOrganizationTeam) => team.name).join(', '),
					languageCode,
					invitedByUser,
					organization,
					inviteLink,
					originUrl
				});
			}

			return reopened;
		} catch (error) {
			if (error === alreadyAccepted) {
				throw error;
			}
			return error;
		}
	}

	/**
	 * Opens an invitation again, for a new code and token, while the stored one still has the status it was read with:
	 * an acceptance that lands in between stays.
	 *
	 * An invitation past its date is read as expired whatever is stored (see `InviteSubscriber`). No acceptance takes
	 * it, so its status is not compared.
	 *
	 * @param invite - The invitation, as read.
	 * @param opening - Who sends it again, and the code and token it is accepted with from now on.
	 * @returns The result of the write, or null when nothing was written.
	 */
	private async reopenInvite(
		invite: IInvite,
		opening: Pick<Invite, 'invitedByUserId' | 'token' | 'code'>
	): Promise<Invite | UpdateResult | null> {
		const reopened = { ...opening, status: InviteStatusEnum.INVITED };
		const isReadAsStored = [InviteStatusEnum.INVITED, InviteStatusEnum.REJECTED].includes(invite.status);
		if (!isReadAsStored) {
			return await super.update(invite.id, reopened);
		}

		try {
			const result = await super.update({ id: invite.id, status: invite.status }, reopened);
			const isWritten = (result as UpdateResult).affected !== 0;
			if (isWritten) {
				return result;
			}
			return null;
		} catch (error) {
			if (error instanceof NotFoundException) {
				return null;
			}
			throw error;
		}
	}

	/**
	 * Sends an acceptance invitation email to all super admin users of the given organization.
	 *
	 * @param organization - The organization details.
	 * @param employee - The employee who accepted the invitation.
	 * @param languageCode - The language code for the email.
	 * @returns A promise that resolves when all emails have been sent.
	 */
	async sendAcceptInvitationEmail(
		organization: IOrganization,
		employee: IEmployee,
		languageCode: LanguagesEnum
	): Promise<void> {
		try {
			const superAdminUsers: IUser[] = await this.userService.getAdminUsers(organization.tenantId);

			if (!superAdminUsers.length) {
				console.warn(`No super admin users found for tenant ${organization.tenantId}`);
				return;
			}

			// Send emails concurrently to all super admin users.
			await Promise.all(
				superAdminUsers.map(async (superAdmin) =>
					this.emailService.sendAcceptInvitationEmail({
						email: superAdmin.email,
						employee,
						organization,
						languageCode
					})
				)
			);
		} catch (error: any) {
			console.error(`Error sending accept invitation email: ${error.message}`, error);
			throw new Error(`Error sending accept invitation email: ${error.message}`);
		}
	}

	/**
	 * Creates an invite for an organization contact and sends an invitation email.
	 *
	 * @param input - The invitation input containing email, role, organization contact,
	 *                organization, and inviter details.
	 * @returns A promise that resolves with the created invite.
	 */
	async createOrganizationContactInvite(input: ICreateOrganizationContactInviteInput): Promise<Invite> {
		// Issuing invitations stays with the user's own session (owner decision Q12, see `createBulk`)
		assertFirstPartyRequest('Inviting a contact');

		const { emailId, roleId, organizationContactId, organizationId, invitedByUserId, originalUrl, languageCode } =
			input;

		// Fetch organization contact, organization, and inviting user concurrently.
		const [organizationContact, organization, invitedByUser] = await Promise.all([
			this.organizationContactService.findOneByIdString(organizationContactId),
			this.organizationService.findOneByIdString(organizationId),
			this.userService.findOneByIdString(invitedByUserId)
		]);

		// Determine the invite expiry period (use default if not provided).
		const inviteExpiryPeriod = organization?.inviteExpiryPeriod ?? DEFAULT_INVITE_EXPIRY_PERIOD;
		const expireDate = addDays(new Date(), inviteExpiryPeriod);

		// Create and populate the invite object.
		const invite = new Invite();
		invite.token = this.createToken(emailId);
		invite.email = emailId;
		invite.roleId = roleId;
		invite.organizationId = organizationId;
		invite.tenantId = RequestContext.currentTenantId();
		invite.invitedByUserId = invitedByUserId;
		invite.status = InviteStatusEnum.INVITED;
		invite.expireDate = expireDate;
		invite.organizationContacts = [organizationContact];

		// Save the invite to the repository.
		const createdInvite = await this.save(invite);

		// Send the invitation email (fire-and-forget).
		this.emailService.inviteOrganizationContact(
			organizationContact,
			invitedByUser,
			organization,
			createdInvite,
			languageCode,
			originalUrl
		);

		return createdInvite;
	}

	/**
	 * Check, if invite exist or expired for user
	 * Validate invited by token
	 *
	 * @param where
	 * @returns
	 */
	async validateByToken(where: FindOptionsWhere<Invite>): Promise<IInvite> {
		try {
			const { email, token } = where;
			// Only an invite token is accepted. Invites mailed before tokens were purpose-typed carry
			// no purpose; they still work because the lookup below also requires the STORED token.
			const payload: string | JwtPayload = verifyPurposeToken(token, TokenPurposeEnum.INVITE, {
				requiredClaims: ['email'],
				allowLegacyUntyped: true
			});

			if (typeof payload === 'object' && 'email' in payload) {
				if (payload.email === email) {
					switch (this.ormType) {
						case MultiORMEnum.MikroORM: {
							const item = await this.mikroOrmRepository.findOneOrFail({
								email,
								token,
								status: InviteStatusEnum.INVITED,
								...(payload['code'] ? { code: payload['code'] } : {}),
								$or: [{ expireDate: { $gte: new Date() } }, { expireDate: null }]
							} as any, { populate: ['organization'] as any });
							return this.serialize(item) as Invite;
						}
						case MultiORMEnum.TypeORM:
						default: {
							const query = this.typeOrmRepository.createQueryBuilder(this.tableName);
							query.setFindOptions({
								select: {
									id: true,
									email: true,
									fullName: true,
									organization: {
										name: true
									}
								},
								relations: {
									organization: true
								}
							});
							query.where((qb: SelectQueryBuilder<Invite>) => {
								qb.andWhere({
									email,
									token,
									status: InviteStatusEnum.INVITED,
									...(payload['code']
										? {
												code: payload['code']
										  }
										: {})
								});
								qb.andWhere([
									{
										expireDate: MoreThanOrEqual(new Date())
									},
									{
										expireDate: IsNull()
									}
								]);
							});
							return await query.getOneOrFail();
						}
					}
				}
			}
			throw new BadRequestException();
		} catch (error) {
			throw new BadRequestException();
		}
	}

	/**
	 * Validate invited by code
	 *
	 * @param where
	 * @returns
	 */
	async validateByCode(where: FindOptionsWhere<Invite>): Promise<IInvite> {
		const { email, code } = where;

		try {
			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const item = await this.mikroOrmRepository.findOneOrFail({
						email,
						code,
						status: InviteStatusEnum.INVITED,
						$or: [{ expireDate: { $gte: new Date() } }, { expireDate: null }]
					} as any, { populate: ['organization'] as any });
					return this.serialize(item) as Invite;
				}
				case MultiORMEnum.TypeORM:
				default: {
					const query = this.typeOrmRepository.createQueryBuilder(this.tableName);
					query.setFindOptions({
						select: {
							id: true,
							email: true,
							fullName: true,
							organization: {
								name: true
							}
						},
						relations: {
							organization: true
						}
					});
					query.where((qb: SelectQueryBuilder<Invite>) => {
						qb.andWhere({
							email,
							code,
							status: InviteStatusEnum.INVITED
						});
						qb.andWhere([
							{
								expireDate: MoreThanOrEqual(new Date())
							},
							{
								expireDate: IsNull()
							}
						]);
					});
					return await query.getOneOrFail();
				}
			}
		} catch (error) {
			console.error(`Can't validate code '${code}' for email '${email}'`, error);
			throw new BadRequestException();
		}
	}

	createToken(email: string): string {
		const token: string = signPurposeToken(TokenPurposeEnum.INVITE, { email });
		return token;
	}

	/**
	 * Find All Invites Using Pagination
	 *
	 * @param options
	 * @returns
	 */
	public async findAllInvites(options: BaseQueryDTO<any>) {
		try {
			// Extract special filters from where clause to handle separately
			// These fields need custom handling and should not be spread directly from restWhere
			const { isExpired, email, invitedByUser, role, projects, teams, ...restWhere } = options?.where || {};

			/**
			 * Build expireDate filter based on isExpired value.
			 * Values may come as "true"/"false" strings from query params or as actual booleans,
			 * so we check for both types to ensure proper handling.
			 */
			const isExpiredBool = isExpired === true || isExpired === 'true';
			const isNotExpiredBool = isExpired === false || isExpired === 'false';

			// Build email filter with LIKE operator for partial matching
			const emailFilter = email
				? { email: Raw((alias) => `${alias} ${LIKE_OPERATOR} :email`, { email: `%${email}%` }) }
				: {};

			// Build role filter with array support (converts single value to array). The role names also come as
			// where[role][name], which the Ever Teams apps have sent since before the filter took arrays
			const roleNames = role?.name ?? role;
			const roleFilter = isNotEmpty(roleNames)
				? { role: { name: In(Array.isArray(roleNames) ? roleNames : [roleNames]) } }
				: {};

			// Build projects filter with defensive array handling
			const projectIds = projects?.id ?? projects;
			const projectsFilter = isNotEmpty(projectIds)
				? { projects: { id: In(Array.isArray(projectIds) ? projectIds : [projectIds]) } }
				: {};

			// Build teams filter with defensive array handling
			const teamIds = teams?.id ?? teams;
			const teamsFilter = isNotEmpty(teamIds)
				? { teams: { id: In(Array.isArray(teamIds) ? teamIds : [teamIds]) } }
				: {};

			/**
			 * Builds the base where condition shared by all filter variations.
			 * This reduces code duplication when handling firstName/lastName search.
			 */
			const buildBaseCondition = () => ({
				tenantId: RequestContext.currentTenantId(),
				...(isNotEmpty(restWhere) ? restWhere : {}),
				...emailFilter,
				...roleFilter,
				...projectsFilter,
				...teamsFilter
			});

			/**
			 * Builds invitedByUser filter condition for a specific field (firstName or lastName).
			 */
			const buildInvitedByUserCondition = (field: 'firstName' | 'lastName') => ({
				invitedByUser: {
					[field]: Raw((alias) => `${alias} ${LIKE_OPERATOR} :invitedByUser`, {
						invitedByUser: `%${invitedByUser}%`
					})
				}
			});

			/**
			 * Build where conditions array.
			 * When filtering by invitedByUser, we need OR conditions to search both firstName and lastName.
			 * When filtering for non-expired invites, we also include invites with null expireDate (Never expire).
			 */
			const buildWhereConditions = () => {
				const conditions = [];
				const baseCondition = buildBaseCondition();

				if (isExpiredBool) {
					// Filter expired invites (expireDate < now)
					const expiredCondition = { ...baseCondition, expireDate: LessThan(new Date()) };

					if (invitedByUser) {
						// Search in both firstName and lastName
						conditions.push({ ...expiredCondition, ...buildInvitedByUserCondition('firstName') });
						conditions.push({ ...expiredCondition, ...buildInvitedByUserCondition('lastName') });
					} else {
						conditions.push(expiredCondition);
					}
				} else if (isNotExpiredBool) {
					// Filter non-expired invites (expireDate >= now OR expireDate is null for "Never expire")
					const notExpiredCondition = { ...baseCondition, expireDate: MoreThanOrEqual(new Date()) };
					const neverExpireCondition = { ...baseCondition, expireDate: IsNull() };

					if (invitedByUser) {
						// Search in both firstName and lastName for both conditions
						conditions.push({ ...notExpiredCondition, ...buildInvitedByUserCondition('firstName') });
						conditions.push({ ...notExpiredCondition, ...buildInvitedByUserCondition('lastName') });
						conditions.push({ ...neverExpireCondition, ...buildInvitedByUserCondition('firstName') });
						conditions.push({ ...neverExpireCondition, ...buildInvitedByUserCondition('lastName') });
					} else {
						conditions.push(notExpiredCondition);
						conditions.push(neverExpireCondition);
					}
				} else {
					// No expireDate filter
					if (invitedByUser) {
						conditions.push({ ...baseCondition, ...buildInvitedByUserCondition('firstName') });
						conditions.push({ ...baseCondition, ...buildInvitedByUserCondition('lastName') });
					} else {
						conditions.push(baseCondition);
					}
				}

				return conditions;
			};

			// A page only makes sense with a page size: `skip` sent without `take` gave a NaN offset,
			// so without a valid `take` the list stays unpaginated, as it already was when neither is sent
			const page = resolveRequestedPage({ take: options?.take, skip: options?.skip });

			const conditions = buildWhereConditions();
			const requestedTeamIds = requestedTeamIdsOf(teamIds);
			const where = await this.keepTeamsInReach(conditions, requestedTeamIds);

			const invites = await super.findAll({
				...(page ? { skip: page.offset, take: page.limit } : {}),
				...(options && options.relations
					? {
							relations: options.relations
					  }
					: {}),
				where
			});
			// The register is readable with the permissions every employee holds; the accept-invite token is not.
			// The caller is ranked by the role stored for them, as `createBulk` ranks an inviter.
			await withholdTokensNotIssuable(invites.items, {
				findCallerRole: () => this.findCurrentUserRoleName(),
				mayIssueInvites: RequestContext.hasPermission(PermissionsEnum.ORG_INVITE_EDIT),
				findRoles: (ids: ID[]) => this.roleService.find({ where: { id: In(ids) } })
			});
			await this.withholdCredentialsOfUnmanagedTeams(invites.items);
			await this.withholdCredentialsOfManagerInvitesOutOfReach(invites.items);
			return invites;
		} catch (error) {
			throw new BadRequestException(error);
		}
	}

	/**
	 * The accepted invitations of the given users that the invitation list (`GET /invite`, {@link findAllInvites})
	 * shows the caller, oldest first: none without the list's permission, ORG_INVITE_VIEW, and, for a caller confined to
	 * the teams they manage, those of their teams and of no team only. Scoped to the tenant and the caller's organization
	 * as every read of this service. Read for the users page, which shows who invited a user; the rows never leave the
	 * server as they are.
	 *
	 * Whole rows are read: on MikroORM `userId` and `invitedByUserId` mirror their relations (`persist: false`), which a
	 * load fills only when it selects the row, never when it names them in its fields.
	 *
	 * @param userIds - The users, at least one.
	 * @returns Their accepted invitations in the caller's reach.
	 */
	public async findAcceptedInvitationsInReach(userIds: ID[]): Promise<IInvite[]> {
		if (isEmpty(userIds)) {
			return [];
		}
		if (!RequestContext.hasPermission(PermissionsEnum.ORG_INVITE_VIEW)) {
			return [];
		}
		const accepted: FindOptionsWhere<Invite> = { userId: In(userIds), status: InviteStatusEnum.ACCEPTED };
		const where = await this.keepTeamsInReach([accepted]);
		return await this.find({ where, order: { createdAt: 'ASC' } });
	}

	/**
	 * The role stored for the signed-in user, which is what `createBulk` ranks an inviter by. The request context's
	 * role (`RequestContext.currentRoleName()`) is the same row by default, but with `JWT_AUTHENTICATED_USER_TTL_MS` set
	 * it may come from a validated context reused for up to five minutes, i.e. from before a role change.
	 *
	 * @returns The role name, or undefined when there is no signed-in user or they hold no role.
	 */
	private async findCurrentUserRoleName(): Promise<string | undefined> {
		const userId = RequestContext.currentUserId();
		if (!userId) {
			return undefined;
		}
		const user: IUser = await this.userService.findOneByIdString(userId, { relations: { role: true } });
		return user?.role?.name;
	}

	/**
	 * Deletes an invitation (`DELETE /invite/:id`, GraphQL `deleteInvite`). A caller confined to the teams they manage
	 * deletes the invitations of no team, and the invitations whose teams they all manage: the delete cancels the
	 * invitation for every one of its teams.
	 *
	 * @param criteria - The invitation's id, or the conditions of the rows to delete.
	 * @param options - Additional conditions.
	 * @returns The result of the delete.
	 */
	public async delete(
		criteria: string | FindOptionsWhere<Invite>,
		options?: LegacyFindOneOptions<Invite>
	): Promise<DeleteResult> {
		const namesOneInvitation = typeof criteria === 'string';

		if (namesOneInvitation && this.isConfinedToManagedTeams()) {
			const teamsOfInvitation = await this.findTeamsOfInvitation(criteria);
			// Nothing is deleted without its teams checked: an invitation that cannot be read is answered as a missing one.
			if (!teamsOfInvitation) {
				return { raw: [], affected: 0 };
			}
			await this.assertManagesEveryTeam(teamsOfInvitation, HANDLE_INVITATION_OF_UNMANAGED_TEAM);
		}

		return await super.delete(criteria, options);
	}

	/**
	 * Whether the caller handles only the invitations of the teams they manage, and the invitations of no team.
	 *
	 * Every employee holds the permissions the invitation routes ask for (ORG_INVITE_VIEW, ORG_INVITE_EDIT), and the
	 * same permissions serve their own invitations (`GET /invite/me`, accepting or rejecting one), so the rule is
	 * applied here rather than through the role. Without one of the {@link ORGANIZATION_WIDE_INVITE_GRANTS}, a caller
	 * handles a team's invitations only when they manage the team, as only a team's managers decide on its join
	 * requests. A call without a request user is an internal one and is left as it was.
	 *
	 * @returns True when the caller is confined to the teams they manage.
	 */
	private isConfinedToManagedTeams(): boolean {
		const user = RequestContext.currentUser();
		if (!user) {
			return false;
		}

		const reachesEveryTeam = RequestContext.hasAnyPermission(ORGANIZATION_WIDE_INVITE_GRANTS);
		return !reachesEveryTeam;
	}

	/**
	 * The teams the caller manages among the ones named, or among every team they reach when none is named: the teams
	 * they created, and the teams their employee manages as a member (`teamManagerMembershipWhere`), the managers who
	 * decide on a team's join requests. Without an employee, a caller manages only the teams they created, which are
	 * read whatever permissions they hold now, as the join requests read them.
	 *
	 * @param teamIds - The teams to look at, or none for every team.
	 * @returns The ids of the teams the caller manages.
	 */
	private async findManagedTeamIds(teamIds?: ID[]): Promise<ID[]> {
		const employeeId = RequestContext.currentEmployeeId();
		const userId = RequestContext.currentUserId();
		const teamFilter = teamIdsWhere(teamIds);
		const managedAsMember = managerMembershipsOf(employeeId, teamFilter);
		const createdByCaller = teamsCreatedBy(userId, teamFilter);
		const managedTeams = [...managedAsMember, ...createdByCaller];

		// A read with no alternative at all would have no condition, and would answer every team.
		if (isEmpty(managedTeams)) {
			return [];
		}

		const teams = await this.organizationTeamService.find({
			select: { id: true },
			where: managedTeams
		});
		return teams.map((team) => team.id);
	}

	/**
	 * The teams among `teams` that a caller confined to the teams they manage does not manage. None for any other
	 * caller, and none for an invitation of no team.
	 *
	 * @param teams - The teams of an invitation.
	 * @returns The teams out of the caller's reach.
	 */
	private async findTeamsOutOfReach(teams: IOrganizationTeam[]): Promise<IOrganizationTeam[]> {
		if (isEmpty(teams)) {
			return [];
		}
		if (!this.isConfinedToManagedTeams()) {
			return [];
		}

		const teamIds = teams.map((team) => team.id);
		const managedTeamIds = await this.findManagedTeamIds(teamIds);
		return teams.filter((team) => !managedTeamIds.includes(team.id));
	}

	/**
	 * Refuses an invitation that names a team the caller does not manage, when they are confined to the teams they
	 * manage. An invitation of no team is left as it was.
	 *
	 * @param teams - The teams of the invitation.
	 * @param refusal - The reason the caller is refused.
	 * @throws {ForbiddenException} When one of them is out of the caller's reach.
	 */
	private async assertManagesEveryTeam(teams: IOrganizationTeam[], refusal: string): Promise<void> {
		const teamsOutOfReach = await this.findTeamsOutOfReach(teams);
		if (isNotEmpty(teamsOutOfReach)) {
			throw new ForbiddenException(refusal);
		}
	}

	/**
	 * Refuses an invitation that makes its invitees managers of a team the caller may not make managers of with their
	 * members' work: accepting it gives what making a member a manager gives a caller who acts for the team's members.
	 *
	 * @param teams - The teams of the invitation.
	 * @throws {ForbiddenException} When one of them is out of the caller's reach.
	 */
	private async assertMayInviteTeamManagers(teams: IOrganizationTeam[]): Promise<void> {
		const teamsOutOfReach = await this.findTeamsOutOfManagerReach(teams);
		if (isNotEmpty(teamsOutOfReach)) {
			throw new ForbiddenException(INVITE_MANAGER_OF_UNMANAGED_TEAM);
		}
	}

	/**
	 * The teams among `teams` the caller may not make managers of with their members' work (`teamsOutOfManagerReach`).
	 * Their own memberships of those teams are read only for a caller who does not act for every employee.
	 *
	 * @param teams - The teams to look at.
	 */
	private async findTeamsOutOfManagerReach<T extends Pick<IOrganizationTeam, 'id'>>(teams: T[]): Promise<T[]> {
		const actsForEveryEmployee = RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE);
		const employeeId = RequestContext.currentEmployeeId();
		const teamIds = teams.map((team) => team.id);
		let callerMemberships: CallerTeamMembership[] = [];
		const readsMemberships = !actsForEveryEmployee && !!employeeId && isNotEmpty(teamIds);
		if (readsMemberships) {
			callerMemberships = await this.typeOrmOrganizationTeamEmployeeRepository.find({
				where: { employeeId, tenantId: RequestContext.currentTenantId(), organizationTeamId: In(teamIds) }
			});
		}
		return teamsOutOfManagerReach(teams, callerMemberships, employeeId, actsForEveryEmployee);
	}

	/**
	 * Removes the accept-invite token and code from every listed invitation that makes its invitee a manager of a team
	 * the caller may not make managers of. Whoever holds either one accepts the invitation with that grant, so the
	 * register applies the check sending and resending apply; the invitation itself stays listed. The teams are read
	 * apart from the register, soft-deleted ones included.
	 *
	 * @param invites - The invitations the register lists.
	 */
	private async withholdCredentialsOfManagerInvitesOutOfReach(invites: IInvite[]): Promise<void> {
		const managerInvites = invites.filter(isManagerInviteWithCredential);
		if (isEmpty(managerInvites)) {
			return;
		}

		const inviteIds = managerInvites.map((invite) => invite.id);
		const teamIdsByInvite = await this.findTeamIdsOfInvitations(inviteIds);
		const namedTeamIds = [...new Set([...teamIdsByInvite.values()].flat())];
		const namedTeams = namedTeamIds.map((id) => ({ id }));
		const teamsOutOfReach = await this.findTeamsOutOfManagerReach(namedTeams);
		const outOfReachIds = new Set(teamsOutOfReach.map((team) => team.id));
		for (const invite of managerInvites) {
			const teamIds = teamIdsByInvite.get(invite.id) ?? [];
			const namesTeamOutOfReach = teamIds.some((teamId) => outOfReachIds.has(teamId));
			if (namesTeamOutOfReach) {
				delete invite.token;
				delete invite.code;
			}
		}
	}

	/**
	 * The MANAGER role of a tenant, which a manager membership carries, or null when the tenant has none. Read by the
	 * tenant given, never the request's: the person accepting an invitation may be signed in to another tenant, or not
	 * at all.
	 *
	 * @param tenantId - The invitation's tenant.
	 */
	async findTeamManagerRole(tenantId: ID): Promise<IRole | null> {
		return await this.roleService.typeOrmRoleRepository.findOne({
			where: { tenantId, name: RolesEnum.MANAGER }
		});
	}

	/**
	 * The columns the team memberships an accepted invitation creates take: the manager ones for an invitation that
	 * makes its invitee a manager of its teams, none for any other.
	 *
	 * @param invite - The invitation being accepted.
	 */
	async findTeamManagerColumnsOf(
		invite: Pick<IInvite, 'isTeamManager' | 'tenantId'>
	): Promise<Partial<TeamManagerColumns>> {
		return await teamManagerColumnsOfInvite(invite, this);
	}

	/**
	 * The teams an invitation names, soft-deleted ones included: a deleted team can be recovered with its invitations,
	 * so an invitation of a deleted team is not one of no team. A deleted team is never among the teams the caller
	 * manages, which are read live.
	 *
	 * @param inviteId - The invitation.
	 * @returns Its teams, or null when it cannot be read.
	 */
	private async findTeamsOfInvitation(inviteId: ID): Promise<IOrganizationTeam[] | null> {
		// The connection drops an undefined id, and the read would then answer any invitation of the tenant.
		if (!inviteId) {
			return null;
		}

		// Read by options: the read by id does not hand `withDeleted` to TypeORM, whose join then leaves deleted teams out.
		const read = await this.findOneOrFailByOptions({
			where: { id: inviteId },
			relations: { teams: true },
			withDeleted: true
		});
		if (!read.success) {
			return null;
		}
		return read.record.teams ?? [];
	}

	/**
	 * Removes the accept-invite token and code from every listed invitation that names a team the caller does not
	 * manage, when they are confined to the teams they manage. Whoever holds either one accepts the invitation into all
	 * its teams, so they take a manager of them all, as sending and resending do; the invitation itself stays listed. The
	 * code is removed too because on MikroORM the register's rows are plain objects, which `@Exclude` does not apply to.
	 * The teams are read apart from the register, soft-deleted ones included, whatever relations and filters it names.
	 *
	 * @param invites - The invitations the register lists.
	 */
	private async withholdCredentialsOfUnmanagedTeams(invites: IInvite[]): Promise<void> {
		if (!this.isConfinedToManagedTeams()) {
			return;
		}
		const withCredential = invites.filter((invite) => carriesAcceptCredential(invite));
		if (isEmpty(withCredential)) {
			return;
		}

		const inviteIds = withCredential.map((invite) => invite.id);
		const teamIdsByInvite = await this.findTeamIdsOfInvitations(inviteIds);
		const teamIdLists = [...teamIdsByInvite.values()];
		const allTeamIds = teamIdLists.flat();
		const namedTeamIds = [...new Set(allTeamIds)];
		if (isEmpty(namedTeamIds)) {
			return;
		}

		const managedTeamIds = await this.findManagedTeamIds(namedTeamIds);
		for (const invite of withCredential) {
			const teamIds = teamIdsByInvite.get(invite.id) ?? [];
			const namesUnmanagedTeam = teamIds.some((teamId) => !managedTeamIds.includes(teamId));
			if (namesUnmanagedTeam) {
				delete invite.token;
				delete invite.code;
			}
		}
	}

	/**
	 * The teams the given invitations name, soft-deleted ones included, read apart from the register.
	 *
	 * @param inviteIds - The invitations, at least one.
	 * @returns The ids of the teams of each invitation, by the invitation's id.
	 */
	private async findTeamIdsOfInvitations(inviteIds: ID[]): Promise<Map<ID, ID[]>> {
		const invites = await super.find({
			where: { id: In(inviteIds) },
			relations: { teams: true },
			withDeleted: true
		});

		const teamIdsByInvite = new Map<ID, ID[]>();
		for (const invite of invites) {
			const teams = invite.teams ?? [];
			const teamIds = teams.map((team) => team.id);
			teamIdsByInvite.set(invite.id, teamIds);
		}
		return teamIdsByInvite;
	}

	/**
	 * The register's conditions kept, for a caller confined to the teams they manage, to the invitations of those teams
	 * and, unless the request names a team, to the invitations of no team, which stay readable as before.
	 *
	 * @param conditions - The conditions of the register request.
	 * @param requestedTeamIds - The teams the request names, if any.
	 * @returns The conditions the register is read with.
	 */
	private async keepTeamsInReach(
		conditions: FindOptionsWhere<Invite>[],
		requestedTeamIds?: ID[]
	): Promise<FindOptionsWhere<Invite>[]> {
		if (!this.isConfinedToManagedTeams()) {
			return conditions;
		}

		const managedTeamIds = await this.findManagedTeamIds(requestedTeamIds);

		const kept: FindOptionsWhere<Invite>[] = [];
		for (const condition of conditions) {
			kept.push(this.keptToManagedTeams(condition, managedTeamIds));
			if (!requestedTeamIds) {
				kept.push(this.keptToNoTeam(condition));
			}
		}
		return kept;
	}

	/**
	 * A register condition kept to the invitations of one of the managed teams. The teams are matched in the database,
	 * in a subquery apart from the join that loads them: sharing that join, TypeORM listed an invitation of several
	 * teams with the managed ones only.
	 *
	 * @param condition - A condition of the register request.
	 * @param managedTeamIds - The teams the caller manages among the ones the request names.
	 * @returns The condition the register is read with.
	 */
	private keptToManagedTeams(condition: FindOptionsWhere<Invite>, managedTeamIds: ID[]): FindOptionsWhere<Invite> {
		if (isEmpty(managedTeamIds)) {
			return { ...condition, id: In([]) };
		}

		if (this.ormType === MultiORMEnum.MikroORM) {
			// The managed teams are among the teams the request names, so their condition takes the place of the request's.
			const ofSomeManagedTeam = mikroOrmTeamsWhere({ $some: { id: { $in: managedTeamIds } } });
			return { ...condition, ...ofSomeManagedTeam };
		}

		const pivot = this.findInviteTeamsPivot();
		if (!pivot) {
			return { ...condition, id: In([]) };
		}
		const reach = linkedToOneOf(pivot, managedTeamIds);
		return { ...condition, id: idInReach(condition.id, reach) };
	}

	/**
	 * A register condition kept to the invitations of no team, which no row of the pivot links to a team, a soft-deleted
	 * one included. Matched through the join that loads the teams, TypeORM took an invitation of a live team and a
	 * deleted one for one of no team: its join leaves the deleted team out, as a row without a team.
	 *
	 * @param condition - A condition of the register request, which names no team.
	 * @returns The condition the register is read with.
	 */
	private keptToNoTeam(condition: FindOptionsWhere<Invite>): FindOptionsWhere<Invite> {
		if (this.ormType === MultiORMEnum.MikroORM) {
			const ofNoTeam = mikroOrmTeamsWhere({ $none: {} });
			return { ...condition, ...ofNoTeam };
		}

		const pivot = this.findInviteTeamsPivot();
		if (!pivot) {
			return { ...condition, id: In([]) };
		}
		const reach = linkedToNoTeam(pivot);
		return { ...condition, id: idInReach(condition.id, reach) };
	}

	/**
	 * The pivot of `Invite.teams` as TypeORM's metadata maps it, quoted by the driver as `readScopedBy` quotes the tables
	 * it reads in a subquery, so the predicates are the same SQL on PostgreSQL, MySQL and SQLite. Null where the metadata
	 * cannot state it, a stand-in repository included, and the register then keeps nothing.
	 *
	 * @returns The pivot, or null.
	 */
	private findInviteTeamsPivot(): IInviteTeamsPivot | null {
		const metadata = this.typeOrmRepository?.metadata;
		const driver = metadata?.dataSource?.driver;
		const describesRelations = typeof metadata?.findRelationWithPropertyPath === 'function';
		const quotesIdentifiers = typeof driver?.escape === 'function';
		if (!describesRelations || !quotesIdentifiers) {
			return null;
		}

		const junction = metadata.findRelationWithPropertyPath('teams')?.junctionEntityMetadata;
		const inviteColumn = junction?.ownerColumns[0];
		const teamColumn = junction?.inverseColumns[0];
		if (!inviteColumn || !teamColumn) {
			return null;
		}

		const quote = (identifier: string) => driver.escape(identifier);
		const tableParts = junction.tablePath.split('.');
		const quotedParts = tableParts.map((part) => quote(part));
		return {
			table: quotedParts.join('.'),
			alias: quote(INVITE_TEAMS_PIVOT_ALIAS),
			inviteColumn: quote(inviteColumn.databaseName),
			teamColumn: quote(teamColumn.databaseName)
		};
	}

	/**
	 * Finds invites associated with the current user.
	 * Retrieves invite items and total count based on the current user's email, status, and expiry date.
	 * Supports different ORMs (Object-Relational Mappers): MikroORM and TypeORM.
	 *
	 * @returns An object containing an array of invite items and the total count of invites.
	 */
	async getCurrentUserInvites(): Promise<IPagination<IInvite>> {
		try {
			let total: number;
			let items: Invite[] = [];

			const user = RequestContext.currentUser();

			// The invitations are found by the caller's address. Those of another workspace are listed only to a caller
			// who has proved they hold it (see holdsProvenAddress), as the workspaces that share it are: until then,
			// the caller's own workspace is the only one, and a caller with none sees no invitation.
			const ownWorkspaceOnly = !holdsProvenAddress(user);
			if (ownWorkspaceOnly && !user.tenantId) {
				return { items: [], total: 0 };
			}
			const scope = ownWorkspaceOnly ? { tenantId: user.tenantId } : {};

			// Define common parameters for querying
			const options: FindManyOptions<Invite> = {
				select: {
					id: true,
					expireDate: true,
					teams: {
						id: true,
						name: true
					}
				},
				where: [
					{
						email: user.email,
						status: InviteStatusEnum.INVITED,
						expireDate: MoreThanOrEqual(new Date()),
						isActive: true,
						isArchived: false,
						...scope
					},
					{
						email: user.email,
						status: InviteStatusEnum.INVITED,
						expireDate: IsNull(),
						isActive: true,
						isArchived: false,
						...scope
					}
				],
				relations: { teams: true }
			};

			switch (this.ormType) {
				case MultiORMEnum.MikroORM:
					const { where, mikroOptions } = parseTypeORMFindToMikroOrm<Invite>(options as FindManyOptions);
					[items, total] = (await this.mikroOrmInviteRepository.findAndCount(where, mikroOptions)) as any;
					items = items.map((entity) => this.serialize(entity)) as Invite[];
					break;
				case MultiORMEnum.TypeORM:
					[items, total] = await this.typeOrmInviteRepository.findAndCount(options);
					break;
				default:
					throw new Error(`Not implemented for ${this.ormType}`);
			}

			return { items, total };
		} catch (error) {
			// Handle the error here, e.g., logging, returning an error response, etc.
			console.error('An error occurred in get current user invites:', error);
			throw new BadRequestException(error); // Re-throwing the error for higher-level handling if needed
		}
	}

	/**
	 * Handle the response to an invitation action.
	 *
	 * @param id The ID of the invitation.
	 * @param action The action to be performed (accept or reject).
	 * @param origin The origin from which the request originated.
	 * @param languageCode The language code for localization.
	 * @returns A promise that resolves to the updated invitation.
	 */
	async handleInvitationResponse(
		id: ID,
		action: InviteActionEnum,
		origin: string,
		languageCode: LanguagesEnum
	): Promise<IInvite> {
		// The invitation is found by the caller's CURRENT address, which they may have typed into their own profile:
		// only a caller who has proved they hold it answers it (see UnconfirmedAddressException). Checked before
		// anything is read, so the 403 is not re-wrapped as a 400 below and says nothing about the invitation.
		if (!holdsProvenAddress(RequestContext.currentUser())) {
			throw new UnconfirmedAddressException();
		}

		try {
			const user = RequestContext.currentUser();
			const currentTenantId = RequestContext.currentTenantId();

			const query = this.typeOrmRepository.createQueryBuilder(this.tableName);

			let invitation: IInvite;

			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const item = await this.mikroOrmRepository.findOne(
						{
							id,
							email: user.email,
							status: InviteStatusEnum.INVITED,
							$or: [{ expireDate: { $gte: new Date() } }, { expireDate: null }]
						} as any,
						{
							populate: ['teams', 'tenant', 'role'] as any[]
						}
					);
					invitation = item ? (this.serialize(item) as Invite) : null;
					break;
				}
				case MultiORMEnum.TypeORM:
				default: {
					query.setFindOptions({
						select: {
							id: true,
							code: true,
							token: true,
							email: true,
							fullName: true,
							organizationId: true,
							invitedByUserId: true,
							tenantId: true,
							isTeamManager: true,
							teams: {
								id: true,
								name: true
							}
						},
						relations: {
							teams: true,
							tenant: true,
							role: true
						}
					});
					query.where((qb: SelectQueryBuilder<Invite>) => {
						qb.andWhere({
							id,
							email: user.email,
							status: InviteStatusEnum.INVITED
						});
						qb.andWhere([
							{
								expireDate: MoreThanOrEqual(new Date())
							},
							{
								expireDate: IsNull()
							}
						]);
					});
					invitation = await query.getOne();
					break;
				}
			}
			if (!invitation) {
				throw new NotFoundException('You do not have any invitation.');
			}

			const {
				fullName,
				email,
				tenant,
				tenantId,
				role,
				organizationId,
				invitedByUserId,
				id: inviteId,
				token,
				code,
				teams
			} = invitation;

			let invitedTenantUser: IUser;

			if (currentTenantId !== tenantId) {
				invitedTenantUser = await this.typeOrmUserRepository.findOne({
					where: { email, tenantId },
					relations: { tenant: true, role: true }
				});
			}

			/**
			 * ACCEPTED
			 */
			if (action === InviteActionEnum.ACCEPTED) {
				/**
				 * Accepted Case - 1
				 * Current user is belong to invited tenant
				 */
				if (user.tenantId === tenantId) {
					// The invitation names an organization the caller's token does not (it is the organization they
					// are joining), so accepting runs outside the organization boundary: the invitation was read above
					// for the caller's own e-mail, still open and unexpired, which is what grants the crossing.
					await runOutsideOrganizationBoundary(() =>
						this.commandBus.execute(
							new InviteAcceptCommand(
								{
									user,
									email,
									token,
									code,
									originalUrl: origin
								},
								languageCode
							)
						)
					);
				}

				/**
				 * Accepted Case - 2
				 * Current user is already part of invited tenant as separate user
				 */
				if (invitedTenantUser) {
					// Claim BEFORE adding the employee to the team — see claimInvite. Without it two
					// parallel acceptances both add the membership and both mark the invite accepted.
					if (!(await this.claimInvite(inviteId))) {
						throw new BadRequestException('Invite has already been accepted');
					}

					try {
						let employee: IEmployee | null;
						switch (this.ormType) {
							case MultiORMEnum.MikroORM:
								employee = await this.mikroOrmEmployeeRepository.findOneOrFail({ userId: invitedTenantUser.id } as any);
								break;
							case MultiORMEnum.TypeORM:
							default:
								employee = await this.typeOrmEmployeeRepository.findOneOrFail({
									where: { userId: invitedTenantUser.id }
								});
								break;
						}
						if (employee) {
							const [team] = teams;
							const managerColumns = await this.findTeamManagerColumnsOf(invitation);
							/**
							 * Add employee to invited team
							 */
							switch (this.ormType) {
								case MultiORMEnum.MikroORM: {
									const em = this.mikroOrmOrganizationTeamEmployeeRepository.getEntityManager();
									const teamEmployee = em.create('OrganizationTeamEmployee', {
										employeeId: employee.id,
										organizationTeamId: team.id,
										roleId: invitedTenantUser.roleId,
										...managerColumns,
										tenantId,
										organizationId
									} as any);
									await em.persistAndFlush(teamEmployee);
									break;
								}
								case MultiORMEnum.TypeORM:
								default:
									await this.typeOrmOrganizationTeamEmployeeRepository.save({
										employeeId: employee.id,
										organizationTeamId: team.id,
										roleId: invitedTenantUser.roleId,
										...managerColumns,
										tenantId,
										organizationId
									});
									break;
							}

							await this.updateInviteStatus(inviteId, InviteStatusEnum.ACCEPTED, invitedTenantUser.id);
						}
					} catch (error) {
						// Nothing consumed the invite after all — hand it back.
						await this.releaseInvite(inviteId);
						throw error;
					}
				}

				/**
				 * Accepted Case - 3
				 * Current user is not belong to invited tenant & current user email with invited tenant is not present
				 */
				if (user.tenantId !== tenantId && !invitedTenantUser) {
					// Claim BEFORE creating the user — see claimInvite. Everything up to here is a
					// read, so without the claim two parallel acceptances of one invite would each
					// create their own tenant user.
					if (!(await this.claimInvite(inviteId))) {
						throw new BadRequestException('Invite has already been accepted');
					}

					try {
						const [team] = teams;
						const names = fullName?.split(' ');
						const managerColumns = await this.findTeamManagerColumnsOf(invitation);
						const newTenantUser = await this.createUser(
							{
								user: {
									firstName: (names && names.length && names[0]) || '',
									lastName: (names && names.length && names[1]) || '',
									email: email,
									tenant: tenant,
									role: role
								},
								organizationId,
								inviteId,
								createdByUserId: invitedByUserId
							},
							team.id,
							languageCode,
							managerColumns
						);
						await this.updateInviteStatus(inviteId, InviteStatusEnum.ACCEPTED, newTenantUser.id);
					} catch (error) {
						// Nothing consumed the invite after all — hand it back.
						await this.releaseInvite(inviteId);
						throw error;
					}
				}
			}

			/**
			 * REJECTED
			 */
			if (action === InviteActionEnum.REJECTED) {
				await this.updateInviteStatus(id, InviteStatusEnum.REJECTED);
			}

			switch (this.ormType) {
				case MultiORMEnum.MikroORM:
					return await this.mikroOrmRepository.findOne({ id } as any);
				case MultiORMEnum.TypeORM:
				default:
					return await this.typeOrmRepository.findOne({
						where: { id },
						select: { status: true }
					});
			}
		} catch (error) {
			// Handle the error here, e.g., logging, returning an error response, etc.
			console.error('An error occurred when accept invitation by ID:', error);
			throw new BadRequestException(error);
		}
	}

	/**
	 * Create a new user.
	 *
	 * @param input The input data for user registration and integration configuration.
	 * @param organizationTeamId The ID of the organization team to associate the user with.
	 * @param languageCode The language code for localization.
	 * @param managerColumns The columns that make the team membership a manager one, for an invitation that makes its
	 *   invitee a manager of the team. None by default: the member holds the account's role on the team, as before.
	 * @returns A promise that resolves to the created user.
	 */
	async createUser(
		input: IUserRegistrationInput & Partial<IAppIntegrationConfig>,
		organizationTeamId: ID,
		languageCode: LanguagesEnum,
		managerColumns: Partial<TeamManagerColumns> = {}
	): Promise<IUser> {
		// Creating an account (an accepted invitation or team join request) stays with the user's own session: a
		// third-party app must not provision accounts (owner decision Q12).
		assertFirstPartyRequest('Creating a user account');

		let tenant = input.user.tenant;

		if (input.createdByUserId) {
			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const creatingUser = await this.mikroOrmUserRepository.findOneOrFail(
						{ id: input.createdByUserId } as any,
						{ populate: ['tenant'] }
					);
					tenant = creatingUser.tenant;
					break;
				}
				case MultiORMEnum.TypeORM:
				default: {
					const creatingUser = await this.typeOrmUserRepository.findOneOrFail({
						where: { id: input.createdByUserId },
						relations: { tenant: true }
					});
					tenant = creatingUser.tenant;
					break;
				}
			}
		}

		/**
		 * Register new user
		 */
		let entity: IUser;
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const em = this.mikroOrmUserRepository.getEntityManager();
				entity = em.create('User', {
					...input.user,
					tenant,
					...(input.password ? { hash: await this.authService.getPasswordHash(input.password) } : {})
				} as any) as any;
				await em.persistAndFlush(entity);
				break;
			}
			case MultiORMEnum.TypeORM:
			default: {
				const create = this.typeOrmUserRepository.create({
					...input.user,
					tenant,
					...(input.password ? { hash: await this.authService.getPasswordHash(input.password) } : {})
				});
				entity = await this.typeOrmUserRepository.save(create);
				break;
			}
		}

		/**
		 * Email automatically verified after accept invitation
		 */
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				await this.mikroOrmUserRepository.nativeUpdate(
					{ id: entity.id } as any,
					{ ...(input.inviteId ? { emailVerifiedAt: freshTimestamp() } : {}) }
				);
				break;
			case MultiORMEnum.TypeORM:
			default:
				await this.typeOrmUserRepository.update(entity.id, {
					...(input.inviteId ? { emailVerifiedAt: freshTimestamp() } : {})
				});
				break;
		}

		/**
		 * Find latest register user with role
		 */
		let user: IUser;
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				user = await this.mikroOrmUserRepository.findOne(
					{ id: entity.id } as any,
					{ populate: ['role'] }
				);
				break;
			case MultiORMEnum.TypeORM:
			default:
				user = await this.typeOrmUserRepository.findOne({
					where: { id: entity.id },
					relations: { role: true }
				});
				break;
		}

		if (input.organizationId) {
			/**
			 * Add user to invited Organization
			 */
			await this.userOrganizationService.addUserToOrganization(user, input.organizationId);

			/**
			 * Create employee associated to invited organization and tenant
			 */
			let employee: IEmployee;
			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const em = this.mikroOrmEmployeeRepository.getEntityManager();
					employee = em.create('Employee', {
						organizationId: input.organizationId,
						tenantId: tenant.id,
						userId: user.id,
						startedWorkOn: freshTimestamp()
					} as any) as any;
					await em.persistAndFlush(employee);
					break;
				}
				case MultiORMEnum.TypeORM:
				default:
					employee = await this.typeOrmEmployeeRepository.save({
						organizationId: input.organizationId,
						tenantId: tenant.id,
						userId: user.id,
						startedWorkOn: freshTimestamp()
					});
					break;
			}

			/**
			 * Add employee to invited team
			 */
			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const em = this.mikroOrmOrganizationTeamEmployeeRepository.getEntityManager();
					const teamEmployee = em.create('OrganizationTeamEmployee', {
						employeeId: employee.id,
						organizationTeamId,
						tenantId: user.tenantId,
						organizationId: input.organizationId,
						roleId: user.roleId,
						...managerColumns
					} as any);
					await em.persistAndFlush(teamEmployee);
					break;
				}
				case MultiORMEnum.TypeORM:
				default:
					await this.typeOrmOrganizationTeamEmployeeRepository.save({
						employeeId: employee.id,
						organizationTeamId,
						tenantId: user.tenantId,
						organizationId: input.organizationId,
						roleId: user.roleId,
						...managerColumns
					});
					break;
			}
		}

		// Extract integration information. A link on an origin this deployment does not serve is
		// replaced by the configured one (see auth/email-link-origin.ts).
		const integration = withAllowedEmailLinks(
			pick(input, ['appName', 'appLogo', 'appSignature', 'appLink', 'companyLink', 'companyName']),
			warnRejectedEmailLink(this.logger, 'the welcome email')
		);

		this.emailService.welcomeUser(input.user, languageCode, input.organizationId, input.originalUrl, integration);
		return user;
	}

	/**
	 * Atomically claims an invite for acceptance, flipping INVITED -> ACCEPTED.
	 *
	 * The expected prior status stays in the WHERE clause, which makes the write its own check:
	 * whichever concurrent acceptance wins the row updates it and gets a non-zero count, and every
	 * other one matches nothing and gets 0.
	 *
	 * Callers MUST claim BEFORE registering a user or creating any membership. Validating the
	 * invite and only marking it accepted afterwards — as these flows used to — let two parallel
	 * acceptances of one invite each run a full registration, because neither had committed
	 * anything the other could see.
	 *
	 * @param inviteId - The invite to claim.
	 * @param userId - Optional user ID to associate with the invite.
	 * @returns `true` if this call claimed the invite, `false` if it was no longer INVITED.
	 */
	async claimInvite(inviteId: ID, userId?: ID): Promise<boolean> {
		const updateData: any = { status: InviteStatusEnum.ACCEPTED };
		if (userId) updateData.userId = userId;

		const where: any = inviteClaimWhere(inviteId);

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return (await this.mikroOrmRepository.nativeUpdate(where, updateData)) > 0;
			case MultiORMEnum.TypeORM:
			default: {
				const { affected } = await this.typeOrmRepository.update(where, updateData);
				return (affected ?? 0) > 0;
			}
		}
	}

	/**
	 * Atomically rejects an invite, flipping INVITED -> REJECTED.
	 *
	 * Same guard as {@link claimInvite}, for the same reason: rejection is the other exit from
	 * INVITED, and an unguarded write by id would let a reject racing an accept overwrite an invite
	 * that has already registered a user, destroying the record of who consumed it.
	 *
	 * Goes straight to the repositories rather than through `update()`. Invite rejection is a
	 * PUBLIC endpoint, and passing object criteria to `TenantAwareCrudService.update` routes them
	 * to `findOneByWhereOptions`, which dereferences `RequestContext.currentUser().tenantId` and
	 * throws when there is no authenticated user.
	 *
	 * @param inviteId - The invite to reject.
	 * @returns `true` if this call rejected the invite, `false` if it was no longer INVITED.
	 */
	async rejectInvite(inviteId: ID): Promise<boolean> {
		const where: any = inviteRejectWhere(inviteId);
		const updateData: any = { status: InviteStatusEnum.REJECTED };

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return (await this.mikroOrmRepository.nativeUpdate(where, updateData)) > 0;
			case MultiORMEnum.TypeORM:
			default: {
				const { affected } = await this.typeOrmRepository.update(where, updateData);
				return (affected ?? 0) > 0;
			}
		}
	}

	/**
	 * Hands a claimed invite back to INVITED after acceptance failed part-way through.
	 *
	 * Claiming up front is what guarantees single use, but it also means a registration that then
	 * throws would strand the invite as ACCEPTED with nobody attached, forcing an admin to re-issue
	 * it. This restores it instead. Best-effort by design: a failed release costs a re-invite,
	 * whereas a failed claim would cost a duplicate acceptance, so only the claim may block.
	 *
	 * @param inviteId - The invite to release.
	 */
	async releaseInvite(inviteId: ID): Promise<void> {
		const where: any = inviteReleaseWhere(inviteId);
		const updateData: any = { status: InviteStatusEnum.INVITED, userId: null };

		try {
			switch (this.ormType) {
				case MultiORMEnum.MikroORM:
					await this.mikroOrmRepository.nativeUpdate(where, updateData);
					break;
				case MultiORMEnum.TypeORM:
				default:
					await this.typeOrmRepository.update(where, updateData);
					break;
			}
		} catch (error) {
			console.error(`Failed to release invite ${inviteId} after a failed acceptance:`, error);
		}
	}

	/**
	 * Update invite status using the active ORM.
	 *
	 * @param inviteId - The invite ID to update
	 * @param status - The new invite status
	 * @param userId - Optional user ID to associate with the invite
	 */
	private async updateInviteStatus(inviteId: ID, status: InviteStatusEnum, userId?: ID): Promise<void> {
		const updateData: any = { status };
		if (userId) updateData.userId = userId;

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				await this.mikroOrmRepository.nativeUpdate({ id: inviteId } as any, updateData);
				break;
			case MultiORMEnum.TypeORM:
			default:
				await this.typeOrmRepository.update(inviteId, updateData);
				break;
		}
	}
}
