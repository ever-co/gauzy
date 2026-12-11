import { Injectable, Logger } from '@nestjs/common';
import { IsNull, LessThan, MoreThan, Or } from 'typeorm';
import { ConfigService } from '@gauzy/config';
import {
	ID,
	IInvite,
	InvitationTypeEnum,
	InviteStatusEnum,
	IOrganizationTeam,
	LanguagesEnum,
	RolesEnum
} from '@gauzy/contracts';
import { isNotEmpty } from '@gauzy/utils';
import { EmailService } from '../email-send/email.service';
import { InviteService } from './invite.service';
import { isReminderDue, reminderClaimLapsedBefore, reminderClaimTime } from './invite-reminder';

/** The invitations of one organization. */
export interface IInviteScope {
	tenantId: ID;
	organizationId: ID;
}

/** The invitation types mailed with the employee invitation, as when they are sent. */
const EMPLOYEE_INVITE_TYPES: string[] = [InvitationTypeEnum.EMPLOYEE, InvitationTypeEnum.CANDIDATE];

/** The roles of an invitation sent before its type was recorded that are read as an employee invitation. */
const EMPLOYEE_INVITE_ROLES: string[] = [RolesEnum.EMPLOYEE, RolesEnum.CANDIDATE];

/**
 * The life of an invitation after it was sent, run in the background: a reminder at the half of its life, and the
 * status `EXPIRED` once it lapses. Reads and writes go through the TypeORM data source with the tenant and the
 * organization stated, never through a request; a caller on MikroORM wraps each call in `runInMikroOrmContext`.
 * Invitations are never deleted.
 */
@Injectable()
export class InviteLifecycleService {
	private readonly logger = new Logger(InviteLifecycleService.name);

	constructor(
		private readonly inviteService: InviteService,
		private readonly emailService: EmailService,
		private readonly configService: ConfigService
	) {}

	/**
	 * The organizations of these tenants that hold pending invitations.
	 *
	 * @param tenantIds - The tenants to look in.
	 */
	async scopesWithPendingInvitations(tenantIds: ID[]): Promise<IInviteScope[]> {
		if (tenantIds.length === 0) {
			return [];
		}
		const rows: IInviteScope[] = await this.inviteService.typeOrmInviteRepository
			.createQueryBuilder('invite')
			.select('invite.tenantId', 'tenantId')
			.addSelect('invite.organizationId', 'organizationId')
			.where('invite.tenantId IN (:...tenantIds)', { tenantIds })
			.andWhere('invite.status = :status', { status: InviteStatusEnum.INVITED })
			.andWhere('invite.organizationId IS NOT NULL')
			.groupBy('invite.tenantId')
			.addGroupBy('invite.organizationId')
			.getRawMany();
		return rows;
	}

	/**
	 * Marks `EXPIRED` the pending invitations of an organization whose expiry date has passed. The rows are kept.
	 *
	 * @param scope - The organization.
	 * @param now - The current time.
	 * @returns How many invitations were marked.
	 */
	async expireLapsed(scope: IInviteScope, now: Date): Promise<number> {
		const result = await this.inviteService.typeOrmInviteRepository.update(
			{
				tenantId: scope.tenantId,
				organizationId: scope.organizationId,
				status: InviteStatusEnum.INVITED,
				expireDate: LessThan(now)
			},
			{ status: InviteStatusEnum.EXPIRED }
		);
		return result.affected ?? 0;
	}

	/**
	 * Sends its reminder to each pending invitation of an organization past the half of its life, once: the reminder
	 * is claimed on the row while it is sent, so two servers never both send it, and recorded as sent once the email
	 * went out. A failed send releases the claim, and a claim left by a server that stopped lapses, so a later pass
	 * tries again.
	 *
	 * @param scope - The organization.
	 * @param now - The current time, when the pass starts; each invitation is judged at the time the pass reaches it.
	 * @returns How many reminders were sent.
	 */
	async remindAtHalfLife(scope: IInviteScope, now: Date): Promise<number> {
		const startedAt = Date.now();
		const candidates: IInvite[] = await this.inviteService.typeOrmInviteRepository.find({
			where: {
				tenantId: scope.tenantId,
				organizationId: scope.organizationId,
				status: InviteStatusEnum.INVITED,
				reminderSentAt: IsNull(),
				expireDate: MoreThan(now)
			},
			relations: { organization: true, role: true, teams: true, invitedByUser: true }
		});

		let sent = 0;
		for (const invite of candidates) {
			const reachedAt = timeInPass(now, startedAt);
			if (!isReminderDue(invite, reachedAt)) {
				continue;
			}
			const reminded = await this.remind(invite, reachedAt);
			if (reminded) {
				sent++;
			}
		}
		return sent;
	}

	/**
	 * Claims and sends the reminder of one invitation, then records it as sent; on failure, releases the claim. The
	 * claim holds only while the invitation still carries the token and the code it was read with: a resend in the
	 * meantime gave it new ones, and a later pass reminds it with those. An invitation to a domain the platform never
	 * emails is left as it is: the email service would drop its reminder without an error.
	 *
	 * @param invite - A pending invitation past the half of its life.
	 * @param now - The current time.
	 * @returns Whether the reminder was sent.
	 */
	private async remind(invite: IInvite, now: Date): Promise<boolean> {
		if (this.emailService.isOfBlockedDomain(invite.email)) {
			return false;
		}

		const claimedAt = reminderClaimTime(now);
		const isUnclaimed = Or(IsNull(), LessThan(reminderClaimLapsedBefore(now)));
		const claim = await this.inviteService.typeOrmInviteRepository.update(
			{
				id: invite.id,
				reminderSentAt: IsNull(),
				reminderClaimedAt: isUnclaimed,
				status: InviteStatusEnum.INVITED,
				expireDate: MoreThan(now),
				token: invite.token,
				code: invite.code
			},
			{ reminderClaimedAt: claimedAt }
		);
		if (claim.affected !== 1) {
			return false;
		}

		try {
			await this.sendReminder(invite);
		} catch (error) {
			this.logger.warn(`The reminder of invitation ${invite.id} could not be sent: ${error?.message}`);
			await this.inviteService.typeOrmInviteRepository.update(
				{ id: invite.id, reminderClaimedAt: claimedAt },
				{ reminderClaimedAt: null }
			);
			return false;
		}

		await this.inviteService.typeOrmInviteRepository.update(
			{ id: invite.id },
			{ reminderSentAt: claimedAt, reminderClaimedAt: null }
		);
		return true;
	}

	/**
	 * Sends the invitation email again, the one of the type it was sent as, with the link and the code the invitation
	 * already carries. The link opens the platform's own accept page.
	 *
	 * @param invite - A pending invitation, with its organization, role, teams and inviter.
	 */
	private async sendReminder(invite: IInvite): Promise<void> {
		const originUrl = this.configService.get('clientBaseUrl') as string;
		const registerUrl = acceptInvitationUrl(originUrl, invite);
		const common = {
			email: invite.email,
			organization: invite.organization,
			originUrl,
			languageCode: languageOfInviter(invite),
			invitedByUser: invite.invitedByUser
		};

		const inviteType = invite.inviteType ?? typeOfUnrecordedInvitation(invite);
		if (inviteType === InvitationTypeEnum.TEAM) {
			const teams: IOrganizationTeam[] = invite.teams ?? [];
			await this.emailService.inviteTeamMember({
				...common,
				teams: teams.map((team) => team.name).join(', '),
				inviteCode: invite.code,
				inviteLink: registerUrl
			});
			return;
		}

		if (EMPLOYEE_INVITE_TYPES.includes(inviteType)) {
			await this.emailService.inviteEmployee({ ...common, registerUrl });
			return;
		}
		await this.emailService.inviteUser({ ...common, role: invite.role?.name, registerUrl });
	}
}

/**
 * The type of an invitation sent before the type was recorded, read from its teams and its role.
 *
 * @param invite - The invitation, with its teams and role.
 */
function typeOfUnrecordedInvitation(invite: IInvite): InvitationTypeEnum {
	const teams: IOrganizationTeam[] = invite.teams ?? [];
	if (isNotEmpty(teams)) {
		return InvitationTypeEnum.TEAM;
	}
	if (EMPLOYEE_INVITE_ROLES.includes(invite.role?.name)) {
		return InvitationTypeEnum.EMPLOYEE;
	}
	return InvitationTypeEnum.USER;
}

/**
 * The time of a pass, moved on by how long the pass has run: sending each email takes time, and an invitation can
 * lapse before the pass reaches it.
 *
 * @param now - The time the pass started at.
 * @param startedAt - The clock when the pass started, in milliseconds.
 */
function timeInPass(now: Date, startedAt: number): Date {
	const elapsed = Date.now() - startedAt;
	return new Date(now.getTime() + elapsed);
}

/**
 * The platform's own accept link of an invitation, as `InviteService` builds it.
 *
 * @param originUrl - The address of the platform's front end.
 * @param invite - The invitation.
 */
function acceptInvitationUrl(originUrl: string, invite: IInvite): string {
	const email = encodeURIComponent(invite.email);
	const token = encodeURIComponent(invite.token);
	return `${originUrl}/#/auth/accept-invite?email=${email}&token=${token}`;
}

/**
 * The language of the inviter, in which the reminder is written, or English.
 *
 * @param invite - The invitation, with its inviter.
 */
function languageOfInviter(invite: IInvite): LanguagesEnum {
	const preferred = invite.invitedByUser?.preferredLanguage;
	const known: string[] = Object.values(LanguagesEnum);
	if (known.includes(preferred)) {
		return preferred as LanguagesEnum;
	}
	return LanguagesEnum.ENGLISH;
}
