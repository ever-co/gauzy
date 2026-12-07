import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import { In, Raw } from 'typeorm';
import { isEmail } from 'class-validator';
import {
	ICreateEmailInvitesInput,
	ICreateEmailInvitesOutput,
	ID,
	IInvite,
	IInviteAccessProfileSource,
	IInviteAddressResult,
	INVITE_ACCESS_PROFILES,
	InviteAddressOutcomeEnum,
	InviteStatusEnum,
	LanguagesEnum
} from '@gauzy/contracts';
import { isEmpty, isNotEmpty } from '@gauzy/utils';
import { RequestContext } from '../core/context';
import { extractRoleIds } from '../user/role-assignment.helper';
import { UserOrganizationService } from '../user-organization/user-organization.services';
import { addressesOfBatch } from './invite-address-file';
import { InviteService } from './invite.service';

/**
 * Whether a bulk invitation is answered address by address: it sends a file of addresses, names an access profile or
 * asks for it. Every other request is answered as it always was.
 *
 * @param input - The bulk invitation.
 */
export function asksForPerAddressResults(input: ICreateEmailInvitesInput): boolean {
	const sendsFile = typeof input.addressFile === 'string';
	const namesProfile = isNotEmpty(input.accessProfileId);
	const asksForResults = input.reportPerAddress === true;
	return sendsFile || namesProfile || asksForResults;
}

/** Where a bulk invitation sends its invitations. */
interface IBatchScope {
	tenantId: ID;
	organizationId: ID;
	teamIds: ID[];
}

/** The people of a batch already where it sends its invitations, by address in lower case. */
interface IBatchMembers {
	/** In the organization and in every team of the batch. */
	members: Set<string>;
	/**
	 * In every team of a batch of teams, whatever their membership of the organization. Without a membership they are
	 * invited, unless `createBulk` skips them because they answered an invitation of one of the batch's teams.
	 */
	inEveryTeam: Set<string>;
}

/**
 * Whether an invitation can still be accepted.
 *
 * @param invite - A stored invitation.
 * @param now - The current time.
 */
function isOpen(invite: IInvite, now: Date): boolean {
	const isPending = invite.status === InviteStatusEnum.INVITED;
	const neverLapses = invite.expireDate === null || invite.expireDate === undefined;
	const isCurrent = neverLapses || new Date(invite.expireDate) >= now;
	return isPending && isCurrent;
}

/**
 * Whether an invitation is still pending past its expiry date, not yet marked expired.
 *
 * @param invite - A stored invitation.
 * @param now - The current time.
 */
function isLapsed(invite: IInvite, now: Date): boolean {
	const isPending = invite.status === InviteStatusEnum.INVITED;
	return isPending && !isOpen(invite, now);
}

/**
 * The open invitation that already covers each address, keyed by the address in lower case.
 *
 * @param pending - The invitations still pending for the addresses of the batch.
 * @param teamIds - The teams of the batch.
 * @param now - The current time.
 */
function openInvitationsAmong(pending: IInvite[], teamIds: ID[], now: Date): Map<string, ID> {
	const invited = new Map<string, ID>();
	for (const invite of pending) {
		const key = invite.email.toLowerCase();
		const isCovering = isOpen(invite, now) && coversBatch(invite, teamIds);
		if (isCovering && !invited.has(key)) {
			invited.set(key, invite.id);
		}
	}
	return invited;
}

/**
 * Whether an open invitation already covers an address of the batch: for a batch of teams, one naming one of its
 * teams, as `createBulk` judges it; for a batch of no team, one naming no team.
 *
 * @param invite - An open invitation of the organization.
 * @param teamIds - The teams of the batch.
 */
function coversBatch(invite: IInvite, teamIds: ID[]): boolean {
	const inviteTeamIds = (invite.teams ?? []).map((team) => team.id);
	if (isEmpty(teamIds)) {
		return isEmpty(inviteTeamIds);
	}
	return inviteTeamIds.some((teamId) => teamIds.includes(teamId));
}

/**
 * Sends a bulk invitation address by address: reads a file of addresses beside the typed ones, grants the role of an
 * access profile, and answers what happened to each address. The invitations themselves are written and mailed by
 * `InviteService.createBulk`, with every check it runs.
 */
@Injectable()
export class InviteBatchService {
	constructor(
		private readonly inviteService: InviteService,
		private readonly userOrganizationService: UserOrganizationService,
		@Optional()
		@Inject(INVITE_ACCESS_PROFILES)
		private readonly accessProfiles?: IInviteAccessProfileSource
	) {}

	/**
	 * @param input - The bulk invitation.
	 * @param languageCode - The language of the emails.
	 */
	async send(input: ICreateEmailInvitesInput, languageCode: LanguagesEnum): Promise<ICreateEmailInvitesOutput> {
		const granted = await this.withProfileRole(input);
		// Checked before anything is read, so a refused request learns nothing about the addresses.
		await this.inviteService.assertMayInvite(granted);

		const addresses = addressesOfBatch(input.emailIds, input.addressFile);
		if (isEmpty(addresses)) {
			throw new BadRequestException('Add at least one address to invite.');
		}

		const scope: IBatchScope = {
			tenantId: RequestContext.currentTenantId() ?? input.tenantId,
			organizationId: input.organizationId,
			teamIds: input.teamIds ?? []
		};
		const valid = addresses.filter((address) => isEmail(address));
		const known = await this.membersAmong(valid, scope);
		const { members } = known;
		const pending = await this.pendingInvitationsOf(valid, scope);
		const now = new Date();
		const invited = openInvitationsAmong(pending, scope.teamIds, now);
		const sendable = valid.filter((address) => {
			const key = address.toLowerCase();
			const isMember = members.has(key);
			return !isMember && !invited.has(key);
		});

		let items: IInvite[] = [];
		if (isNotEmpty(sendable)) {
			await this.expireLapsed(pending, sendable, now);
			const sent = await this.inviteService.createBulk({ ...granted, emailIds: sendable }, languageCode);
			items = sent.items;
		}

		const sentIds = new Map<string, ID>(items.map((item) => [item.email.toLowerCase(), item.id]));
		const results = addresses.map((address) => this.resultOf(address, known, invited, sentIds));
		const ignored = results.filter((result) => result.outcome !== InviteAddressOutcomeEnum.SENT).length;

		return { items, total: items.length, ignored, results };
	}

	/**
	 * The bulk invitation with the role of its access profile, when it names one.
	 *
	 * @param input - The bulk invitation.
	 */
	private async withProfileRole(input: ICreateEmailInvitesInput): Promise<ICreateEmailInvitesInput> {
		if (isEmpty(input.accessProfileId)) {
			return input;
		}
		if (!this.accessProfiles) {
			throw new BadRequestException('Access profiles are not available on this server. Choose a role instead.');
		}

		const roleId = await this.accessProfiles.roleIdOf(input.accessProfileId);
		if (isEmpty(roleId)) {
			throw new BadRequestException('This access profile grants no role you can give. Choose another profile.');
		}

		const namedRoleIds = extractRoleIds(input);
		const namesAnotherRole = namedRoleIds.some((namedRoleId) => namedRoleId !== roleId);
		if (namesAnotherRole) {
			throw new BadRequestException('The access profile and the role must name the same role.');
		}
		return { ...input, roleId };
	}

	/**
	 * The addresses, in lower case, of the users of the tenant already in the organization and in every team of the
	 * batch, and of those already in every team of a batch of teams.
	 *
	 * @param addresses - Valid addresses of the batch.
	 * @param scope - Where the batch sends its invitations.
	 */
	private async membersAmong(addresses: string[], scope: IBatchScope): Promise<IBatchMembers> {
		const members = new Set<string>();
		const inEveryTeam = new Set<string>();
		if (isEmpty(addresses)) {
			return { members, inEveryTeam };
		}

		const lowered = addresses.map((address) => address.toLowerCase());
		const users = await this.inviteService.typeOrmUserRepository.find({
			select: { id: true, email: true },
			where: {
				tenantId: scope.tenantId,
				email: Raw((column) => `LOWER(${column}) IN (:...addresses)`, { addresses: lowered })
			}
		});
		if (isEmpty(users)) {
			return { members, inEveryTeam };
		}

		const userIds = users.map((user) => user.id);
		const memberships = await this.userOrganizationService.typeOrmUserOrganizationRepository.find({
			select: { userId: true },
			where: {
				tenantId: scope.tenantId,
				organizationId: scope.organizationId,
				userId: In(userIds),
				isActive: true
			}
		});
		const inOrganization = new Set(memberships.map((membership) => membership.userId));
		const teamsOf = await this.teamsOfUsers(userIds, scope);
		const isTeamBatch = isNotEmpty(scope.teamIds);

		for (const user of users) {
			const key = user.email.toLowerCase();
			const userTeams = teamsOf.get(user.id) ?? new Set<ID>();
			const isInEveryTeam = scope.teamIds.every((teamId) => userTeams.has(teamId));
			if (isTeamBatch && isInEveryTeam) {
				inEveryTeam.add(key);
			}
			if (inOrganization.has(user.id) && isInEveryTeam) {
				members.add(key);
			}
		}
		return { members, inEveryTeam };
	}

	/**
	 * The teams of the batch each user is already in.
	 *
	 * @param userIds - Users of the tenant.
	 * @param scope - Where the batch sends its invitations.
	 */
	private async teamsOfUsers(userIds: ID[], scope: IBatchScope): Promise<Map<ID, Set<ID>>> {
		const teamsOf = new Map<ID, Set<ID>>();
		if (isEmpty(scope.teamIds)) {
			return teamsOf;
		}

		const rows = await this.inviteService.typeOrmOrganizationTeamEmployeeRepository.find({
			where: {
				tenantId: scope.tenantId,
				organizationTeamId: In(scope.teamIds),
				employee: { userId: In(userIds) }
			},
			relations: { employee: true }
		});
		for (const row of rows) {
			const userId = row.employee.userId;
			const teams = teamsOf.get(userId) ?? new Set<ID>();
			teams.add(row.organizationTeamId);
			teamsOf.set(userId, teams);
		}
		return teamsOf;
	}

	/**
	 * The invitations of the organization still pending for these addresses, lapsed ones included, with their teams.
	 *
	 * @param addresses - Valid addresses of the batch.
	 * @param scope - Where the batch sends its invitations.
	 */
	private async pendingInvitationsOf(addresses: string[], scope: IBatchScope): Promise<IInvite[]> {
		if (isEmpty(addresses)) {
			return [];
		}

		const lowered = addresses.map((address) => address.toLowerCase());
		return await this.inviteService.typeOrmInviteRepository.find({
			where: {
				tenantId: scope.tenantId,
				organizationId: scope.organizationId,
				status: InviteStatusEnum.INVITED,
				email: Raw((column) => `LOWER(${column}) IN (:...addresses)`, { addresses: lowered })
			},
			relations: { teams: true }
		});
	}

	/**
	 * Marks `EXPIRED` the lapsed invitations still pending for the addresses the batch sends to, as the hourly follow-up
	 * does; the rows are kept. `createBulk` takes an invitation still pending for one of the batch's teams as covering
	 * the address even once it lapsed, and would send nothing.
	 *
	 * @param pending - The invitations still pending for the addresses of the batch.
	 * @param sendable - The addresses the batch sends to.
	 * @param now - The current time.
	 */
	private async expireLapsed(pending: IInvite[], sendable: string[], now: Date): Promise<void> {
		const sendableKeys = new Set(sendable.map((address) => address.toLowerCase()));
		const lapsed = pending.filter((invite) => {
			const isForSendable = sendableKeys.has(invite.email.toLowerCase());
			return isForSendable && isLapsed(invite, now);
		});
		if (isEmpty(lapsed)) {
			return;
		}

		const lapsedIds = lapsed.map((invite) => invite.id);
		await this.inviteService.typeOrmInviteRepository.update(
			{ id: In(lapsedIds), status: InviteStatusEnum.INVITED },
			{ status: InviteStatusEnum.EXPIRED }
		);
	}

	/**
	 * What happened to one address of the batch.
	 *
	 * @param address - An address as given.
	 * @param known - The members of the batch, and the people already in every team of it.
	 * @param invited - The open invitation covering each address, in lower case.
	 * @param sentIds - The invitation sent to each address, in lower case.
	 */
	private resultOf(
		address: string,
		known: IBatchMembers,
		invited: Map<string, ID>,
		sentIds: Map<string, ID>
	): IInviteAddressResult {
		if (!isEmail(address)) {
			return { email: address, outcome: InviteAddressOutcomeEnum.INVALID };
		}

		const key = address.toLowerCase();
		if (known.members.has(key)) {
			return { email: address, outcome: InviteAddressOutcomeEnum.MEMBER };
		}
		if (invited.has(key)) {
			return { email: address, outcome: InviteAddressOutcomeEnum.ALREADY_INVITED, inviteId: invited.get(key) };
		}
		if (sentIds.has(key)) {
			return { email: address, outcome: InviteAddressOutcomeEnum.SENT, inviteId: sentIds.get(key) };
		}
		// `createBulk` skipped it: the person answered an invitation of the batch's teams and is already in every one of
		// them, or an invitation of its teams was sent in the meantime.
		if (known.inEveryTeam.has(key)) {
			return { email: address, outcome: InviteAddressOutcomeEnum.MEMBER };
		}
		return { email: address, outcome: InviteAddressOutcomeEnum.ALREADY_INVITED };
	}
}
