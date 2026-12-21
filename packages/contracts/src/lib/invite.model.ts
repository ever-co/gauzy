import { IRelationalRole, IRole } from './role.model';
import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { IRelationalUser, IUser, IUserRegistrationInput, LanguagesEnum } from './user.model';
import { IOrganizationProject } from './organization-projects.model';
import { IOrganization } from './organization.model';
import { IOrganizationContact } from './organization-contact.model';
import { IOrganizationDepartment } from './organization-department.model';
import { IEmployee } from './employee.model';
import { IOrganizationTeam } from './organization-team.model';

export enum InviteStatusEnum {
	INVITED = 'INVITED',
	ACCEPTED = 'ACCEPTED',
	EXPIRED = 'EXPIRED',
	REJECTED = 'REJECTED'
}

export enum InviteActionEnum {
	ACCEPTED = 'ACCEPTED',
	REJECTED = 'REJECTED'
}

export enum InvitationTypeEnum {
	USER = 'USER',
	EMPLOYEE = 'EMPLOYEE',
	CANDIDATE = 'CANDIDATE',
	TEAM = 'TEAM'
}

export enum InvitationExpirationEnum {
	DAY = 1,
	WEEK = 7,
	TWO_WEEK = 14,
	MONTH = 30,
	NEVER = 'Never'
}

interface IInviteBase extends IBasePerTenantAndOrganizationEntityModel {
	email: string;
	token: string;
	code?: string;
	status: InviteStatusEnum;
	expireDate: Date;
	actionDate?: Date;
	fullName?: string;
	isExpired?: boolean;
	/**
	 * When the reminder of the invitation was sent, at the half of its life. Null until then, and for an invitation
	 * that never lapses.
	 */
	reminderSentAt?: Date | null;
	/**
	 * The type the invitation was sent as, which picks its email: user, employee, candidate or team. Null for an
	 * invitation sent before the type was recorded.
	 */
	inviteType?: InvitationTypeEnum | null;
}

interface IInviteAssociations extends IRelationalUser, IRelationalRole {
	projects?: IOrganizationProject[];
	teams?: IOrganizationTeam[];
	organizationContacts?: IOrganizationContact[];
	departments?: IOrganizationDepartment[];
}

export interface IInvite extends IInviteBase, IInviteAssociations {
	invitedByUser?: IUser;
	invitedByUserId?: ID;
	/**
	 * The member without an account this invitation hands over: accepting it, with a new or an existing account,
	 * moves that member's time, timesheets, assignments, teams and rates to the person, and removes the placeholder.
	 * Null for every other invitation.
	 */
	placeholderEmployeeId?: ID | null;
	/**
	 * Whether accepting makes the person a manager of the invitation's teams, as making a member a manager of a team
	 * does. False for every other invitation.
	 */
	isTeamManager?: boolean;
}

export interface IInviteAcceptInput extends IUserRegistrationInput {
	email: string;
	token: string;
	code: string;
	inviteId?: ID;
	originalUrl?: string;
}

export interface IInviteRejectInput extends Pick<IInviteAcceptInput, 'email' | 'token' | 'code'> {}

export interface IInviteResendInput extends IBasePerTenantAndOrganizationEntityModel {
	inviteId: ID;
	inviteType: InvitationTypeEnum;
	[x: string]: any;
}

export interface ICreateEmailInvitesInput extends IBasePerTenantAndOrganizationEntityModel {
	emailIds: ID[];
	projectIds?: ID[];
	organizationContactIds?: ID[];
	departmentIds?: ID[];
	teamIds?: ID[];
	roleId: ID;
	inviteType: InvitationTypeEnum;
	startedWorkOn: Date;
	appliedDate?: Date;
	invitationExpirationPeriod?: number | string;
	fullName?: string;
	queryParams?: IInviteQueryParamMap;
	/**
	 * Makes the invitees managers of the invitation's teams when they accept. Only a caller who may make managers of
	 * each of those teams with their members' work asks for it; without it the invitees join as members.
	 */
	isTeamManager?: boolean;
	/**
	 * The text of a file of addresses (one per line, or rows of a CSV file), read on the server beside `emailIds`,
	 * within {@link INVITE_ADDRESS_FILE_MAX_BYTES} and {@link INVITE_ADDRESS_FILE_MAX_ROWS}.
	 */
	addressFile?: string;
	/** The access profile whose role the invitations grant, in place of naming the role. */
	accessProfileId?: ID;
	/** Asks for the result of each address ({@link ICreateEmailInvitesOutput.results}). */
	reportPerAddress?: boolean;
	[x: string]: any;
}

/** What a bulk invitation did with one address it was given. */
export enum InviteAddressOutcomeEnum {
	/** An invitation was sent. */
	SENT = 'SENT',
	/** A user of the tenant with this address is already a member of the organization, and of every team named. */
	MEMBER = 'MEMBER',
	/** Not an email address. */
	INVALID = 'INVALID',
	/** An open invitation of the organization already covers the address; it can be resent. */
	ALREADY_INVITED = 'ALREADY_INVITED'
}

/** The result of one address of a bulk invitation. */
export interface IInviteAddressResult {
	email: string;
	outcome: InviteAddressOutcomeEnum;
	/** The invitation sent, or the open invitation that already covers the address. */
	inviteId?: ID;
}

/** The most a file of invitation addresses may weigh, in bytes. */
export const INVITE_ADDRESS_FILE_MAX_BYTES = 256 * 1024;

/** The most addresses a file of invitation addresses may hold. */
export const INVITE_ADDRESS_FILE_MAX_ROWS = 500;

export interface ICreateOrganizationContactInviteInput extends IBasePerTenantAndOrganizationEntityModel {
	emailId: string;
	organizationContactId: ID;
	roleId: ID;
	invitedByUserId: ID;
	originalUrl: string;
	languageCode: LanguagesEnum;
}

export interface ICreateEmailInvitesOutput {
	items: IInvite[];
	total: number;
	ignored: number;
	/**
	 * The result of each address, in the order given. Answered only to a request that sends a file of addresses, an
	 * access profile or `reportPerAddress`; every other request is answered without it, as it always was.
	 */
	results?: IInviteAddressResult[];
}

export interface IInviteFindInput extends IBasePerTenantAndOrganizationEntityModel {
	invitationType?: InvitationTypeEnum;
}

export interface IPublicInviteFindInput extends Pick<IInviteBase, 'email' | 'token'> {}

export interface IInviteUpdateInput {
	status: InviteStatusEnum;
}

export interface IInviteViewModel extends IBasePerTenantAndOrganizationEntityModel {
	email: string;
	expireDate: string;
	createdDate: string;
	imageUrl: string;
	fullName: string;
	roleName?: string;
	status: string;
	projectNames: string[];
	clientNames: string[];
	departmentNames: string[];
	token: string;
}

// Common base for invite models that share email, registerUrl, languageCode, invitedByUser, and originUrl.
export interface IBaseInviteModel extends IBasePerTenantAndOrganizationEntityModel {
	email: string;
	registerUrl?: string;
	languageCode: LanguagesEnum;
	invitedByUser: IUser;
	originUrl?: string;
}

// Invite User Model adds a role property to the base invite.
export interface IInviteUserModel extends IBaseInviteModel {
	role: string;
}

// Invite Employee Model extends the base invite and any additional associations.
export interface IInviteEmployeeModel extends IBaseInviteModel, IInviteAssociations {}

// Invite Team Member Model has a slightly different shape, so it remains separate.
// It extends from the base organization entity.
export interface IInviteTeamMemberModel extends IBasePerTenantAndOrganizationEntityModel, IBaseInviteModel {
	teams: string;
	inviteCode: string;
	[x: string]: any;
}

export interface IJoinEmployeeModel extends IBasePerTenantAndOrganizationEntityModel {
	email: string;
	employee: IEmployee;
	organization: IOrganization;
	languageCode: LanguagesEnum;
}

/**
 * Parameters required to create an Invite.
 */
export interface ICreateInviteSeedParams extends IBasePerTenantAndOrganizationEntityModel {
	superAdmins: IUser[];
	roles: IRole[];
}

export interface IInviteQueryParamMap {
	[key: string]: keyof IInvite;
}
