// Modified code from https://github.com/xmlking/ngx-starter-kit.
// MIT License, see https://github.com/xmlking/ngx-starter-kit/blob/develop/LICENSE
// Copyright (c) 2018 Sumanth Chinthagunta

import { IRole } from './role.model';
import { IBasePerTenantEntityModel, IBaseRelationsEntityModel, ID } from './base-entity.model';
import { ITag } from './tag.model';
import { IEmployee } from './employee.model';
import { IPayment } from './payment.model';
import { IUserOrganization } from './user-organization.model';
import { IInvite } from './invite.model';
import { ICandidate } from './candidate.model';
import { IRelationalImageAsset } from './image-asset.model';
import { IOrganization, TimeFormatEnum } from './organization.model';
import { ISocialAccount } from './social-account.model';
import { IOrganizationTeam } from './organization-team.model';
import { ITermsAcceptanceInput } from './terms-acceptance.model';

// Define the UserStats type
export interface UserStats {
	count: number; // Total number of users
	lastMonthActiveUsers: number; // Number of users who were active in the last 30 days
}

// Interface for options to be passed to the findMeUser method.
export interface IFindMeUser extends IBaseRelationsEntityModel {
	readonly includeEmployee?: boolean;
	readonly includeOrganization?: boolean;
}

/**
 * Utility type to exclude `createdByUser` and `createdByUserId` fields.
 */
export type ExcludeCreatedByUserFields<T, K extends keyof T = never> = Omit<T, 'createdByUser' | 'createdByUserId' | K>;

export interface IRelationalUser {
	user?: IUser; // User who performed the action (if applicable).
	userId?: ID; // The ID of the user who performed the action (if applicable).
}

/**
 * Per-user UI state of the AI chat panel (docked assistant sidebar).
 *
 * Stored server-side under `IUserUiPreferences.aiChat` so the panel opens the
 * way the user left it on any browser/device. Every field is optional: a
 * missing field means "no preference recorded", and the client falls back to
 * its local mirror and then to the plugin default.
 */
export type IAiChatUiPreferences = {
	/** Whether the docked panel is open. */
	expanded?: boolean;
	/** Which side of the canvas the panel docks to. */
	position?: 'start' | 'end';
	/** Panel width in CSS pixels. */
	width?: number;
	/** Whether the panel fills the canvas (`Menu | Chat`). */
	maximized?: boolean;
};

/**
 * Per-user customization of the Quick Actions dialog and its keyboard shortcuts.
 *
 * Stored server-side under `IUserUiPreferences.quickActions` as OVERRIDES of the built-in
 * defaults, so actions and default shortcuts added by a later release still reach the user.
 * No stored object means "the defaults", exactly as before the feature existed.
 */
export type IQuickActionsUiPreferences = {
	/**
	 * Action ids in the user's order. Actions are only ever reordered within their group;
	 * an action missing from the list keeps its default place after the listed ones.
	 */
	order?: string[];
	/**
	 * Action id → shortcut, in hotkeys-js syntax (`'shift+i'`, `'a+e'`). An empty string means
	 * the user removed that action's shortcut; an action missing from the map keeps its default.
	 */
	shortcuts?: Record<string, string>;
};

/**
 * Per-user keyboard bindings of the clients' command registries, stored server-side under
 * `IUserUiPreferences.keyboard` so a rebinding follows the person to every device. Keyed by command id; the
 * value is the binding in the client's own syntax (`'shift+i'`, `'g t'`); an empty string removes the default.
 */
export type IKeyboardUiPreferences = {
	bindings?: Record<string, string>;
};

/**
 * The person's newsletter subscription, stored server-side under `IUserUiPreferences.newsletter` by a client's sign-up
 * flow (Ever Teams' `/api/subscribe`) once the mailing list took the address, so the opt-in is not offered to them again
 * on any device (ever-co/ever-teams#5097): when, and the list status, `pending` while the list waits for the owner of
 * an address other than the person's verified one to confirm it.
 */
export type INewsletterUiPreferences = {
	subscribedAt?: string;
	status?: 'subscribed' | 'pending';
};

/** A feature's state: a plain JSON object (the API rejects arrays and primitives at the top level). */
export type UiPreferenceFeature = { [key: string]: unknown };

/**
 * Free-form, per-user UI preferences persisted on the `user` row as JSON.
 *
 * Keyed by feature (`aiChat`, ...). Each feature owns one object; the API
 * merges SHALLOWLY per top-level key (a patch replaces the whole feature
 * object), so features never clobber each other's state.
 */
export interface IUserUiPreferences {
	aiChat?: IAiChatUiPreferences;
	quickActions?: IQuickActionsUiPreferences;
	keyboard?: IKeyboardUiPreferences;
	newsletter?: INewsletterUiPreferences;
	/** Any other feature: ONE plain (non-array) object per feature key. */
	[feature: string]: UiPreferenceFeature | undefined;
}

/**
 * Body of `PUT /user/ui-preferences`: one or more feature objects to replace — a `null` value
 * REMOVES that feature's stored state (the endpoint rejects primitives).
 */
export interface IUserUiPreferencesUpdateInput {
	aiChat?: IAiChatUiPreferences | null;
	quickActions?: IQuickActionsUiPreferences | null;
	keyboard?: IKeyboardUiPreferences | null;
	newsletter?: INewsletterUiPreferences | null;
	[feature: string]: UiPreferenceFeature | null | undefined;
}

export interface IUser extends IBasePerTenantEntityModel, IRelationalImageAsset {
	thirdPartyId?: string;
	name?: string;
	firstName?: string;
	lastName?: string;
	email?: string;
	phoneNumber?: string;
	username?: string;
	timeZone?: string;
	timeFormat?: TimeFormatEnum;
	role?: IRole;
	roleId?: IRole['id'];
	hash?: string;
	imageUrl?: string;
	employee?: IEmployee;
	employeeId?: IEmployee['id'];
	candidate?: ICandidate;
	candidateId?: ICandidate['id'];
	defaultTeam?: IOrganizationTeam;
	defaultTeamId?: ID;
	lastTeam?: IOrganizationTeam;
	lastTeamId?: ID;
	defaultOrganization?: IOrganization;
	defaultOrganizationId?: ID;
	lastOrganization?: IOrganization;
	lastOrganizationId?: ID;
	tags?: ITag[];
	preferredLanguage?: string;
	payments?: IPayment[];
	preferredComponentLayout?: ComponentLayoutStyleEnum;
	/** Per-user, per-feature UI state (see {@link IUserUiPreferences}). */
	uiPreferences?: IUserUiPreferences;
	fullName?: string;
	organizations?: IUserOrganization[];
	isImporting?: boolean;
	sourceId?: string;
	code?: string;
	codeExpireAt?: Date;
	emailVerifiedAt?: Date;
	lastLoginAt?: Date;
	isEmailVerified?: boolean;
	emailToken?: string;
	invites?: IInvite[];
	socialAccounts?: ISocialAccount[];
}

export interface IUserFindInput extends IBasePerTenantEntityModel {
	thirdPartyId?: string;
	firstName?: string;
	lastName?: string;
	email?: string;
	phoneNumber?: string;
	username?: string;
	role?: IRole;
	roleId?: string;
	imageUrl?: string;
	preferredLanguage?: LanguagesEnum;
}

/**
 * Registration input.
 *
 * Extends {@link ITermsAcceptanceInput}, so the `terms` claims a signup form
 * collected travel with the payload instead of being dropped on the floor. Both
 * entry points that create a user — `POST /auth/register` and the four
 * invite-acceptance handlers — funnel through this shape.
 */
export interface IUserRegistrationInput extends ITermsAcceptanceInput {
	user: IUser;
	password?: string;
	confirmPassword?: string;
	originalUrl?: string;
	organizationId?: string;
	createdByUserId?: string;
	isImporting?: boolean;
	sourceId?: string;
	inviteId?: string;
	featureAsEmployee?: boolean;
	/**
	 * The Stripe Checkout Session (`cs_live_...` / `cs_test_...`) the registrant completed on the shared
	 * checkout, when they arrive from it. Hosted deployments use it as proof of purchase; ignored elsewhere.
	 */
	stripeCheckoutSessionId?: string;
}

/**
 * email verification token payload
 */
export interface IVerificationTokenPayload extends IUserEmailInput {
	id: string;
}

export interface IUserEmailInput {
	email: string;
}

/** Asks for the sign-in code of an address by email (`POST /api/auth/signin.email`). */
export interface ISigninCodeRequestInput extends IUserEmailInput {
	/** The email carries the code without the sign-in link, whose use would spend the code. */
	codeOnly?: boolean;
}

export interface IUserPasswordInput {
	password: string;
}

export interface IUserTokenInput {
	token: string;
}

export interface IUserCodeInput {
	code: string;
}

export interface IUserLoginInput extends IUserEmailInput, IUserPasswordInput {}

export interface IDefaultTeam {
	defaultTeamId?: ID;
}

export interface IDefaultUserOrganization {
	defaultOrganizationId?: ID;
}

export interface ILastTeam {
	lastTeamId?: ID;
}

export interface ILastOrganization {
	lastOrganizationId?: ID;
}

export interface ILastLoginAtInput {
	lastLoginAt?: Date;
}

export interface IWorkspaceResponse extends IUserTokenInput {
	user: IUser;
	/** True when signing in to this workspace asks for a two-factor authentication code. */
	twoFactorRequired?: boolean;
}

export interface IWorkSpace {
	id: string;
	name: string;
	imgUrl: string;
	isOnline: boolean;
	isSelected?: boolean;
}

export interface IUserSigninWorkspaceResponse {
	workspaces: IWorkspaceResponse[];
	confirmed_email: string;
	show_popup: boolean;
	total_workspaces: number;
	defaultTeamId?: ID;
	defaultOrganizationId?: ID;
	lastTeamId?: ID;
	lastOrganizationId?: ID;
	/** `GET /auth/workspaces` only: the caller's own workspace is all it lists until they confirm their address. */
	awaitsAddressConfirmation?: boolean;
	/** Set with `awaitsAddressConfirmation`: whether `POST /auth/email/verify/resend-link` sends them the link. */
	canSendConfirmationLink?: boolean;
}

export interface IAuthResponse {
	user: IUser;
	token: string;
	refresh_token?: string;
	/** True when the organization of this session asks its members to turn on two-factor authentication and this user has not. */
	twoFactorSetupRequired?: boolean;
}
export interface IUserCreateInput extends IRelationalImageAsset {
	firstName?: string;
	lastName?: string;
	email?: string;
	phoneNumber?: string;
	username?: string;
	role?: IRole;
	roleId?: string;
	hash?: string;
	imageUrl?: string;
	tags?: ITag[];
	preferredLanguage?: LanguagesEnum;
	preferredComponentLayout?: ComponentLayoutStyleEnum;
	timeZone?: string;
	timeFormat?: TimeFormatEnum;
	defaultTeam?: IOrganizationTeam;
	defaultTeamId?: ID;
	lastTeam?: IOrganizationTeam;
	lastTeamId?: ID;
	defaultOrganization?: IOrganization;
	defaultOrganizationId?: ID;
	lasOrganization?: IOrganization;
	lastOrganizationId?: ID;
}

/** What confirms that a change of one's own email or password comes from the owner of the account: one of the two. */
export interface IAccountChangeProof {
	/** The caller's present password. */
	currentPassword?: string;
	/** The code of the sign-in code email (`POST /api/auth/signin.email`), sent to the caller's present address. */
	currentEmailCode?: string;
}

export interface IUserUpdateInput extends IUserCreateInput, IAccountChangeProof {
	id?: string;
}

/** The `code` of the API's answer when a change of one's own email or password has to be confirmed. */
export enum CurrentPasswordErrorCode {
	REQUIRED = 'CURRENT_PASSWORD_REQUIRED',
	INVALID = 'CURRENT_PASSWORD_INVALID',
	/** The account has no password: only the emailed code confirms the change. */
	EMAIL_CODE_REQUIRED = 'CURRENT_EMAIL_CODE_REQUIRED',
	EMAIL_CODE_INVALID = 'CURRENT_EMAIL_CODE_INVALID'
}

/** The body of the API's answer when a change of one's own email or password has to be confirmed. */
export interface ICurrentPasswordRefusal {
	code: CurrentPasswordErrorCode;
	message: string;
	/** Whether this API takes `currentEmailCode`. Absent from an API that only knows the password. */
	acceptsEmailCode?: boolean;
}

export enum LanguagesEnum {
	ENGLISH = 'en',
	BULGARIAN = 'bg',
	HEBREW = 'he',
	RUSSIAN = 'ru',
	FRENCH = 'fr',
	SPANISH = 'es',
	CHINESE = 'zh',
	GERMAN = 'de',
	PORTUGUESE = 'pt',
	ITALIAN = 'it',
	DUTCH = 'nl',
	POLISH = 'pl',
	ARABIC = 'ar'
}

export enum ComponentLayoutStyleEnum {
	CARDS_GRID = 'CARDS_GRID',
	TABLE = 'TABLE'
}

export enum ProviderEnum {
	GITHUB = 'github',
	GOOGLE = 'google',
	FACEBOOK = 'facebook',
	TWITTER = 'twitter'
}

export interface IUserViewModel extends IBasePerTenantEntityModel {
	fullName: string;
	email: string;
	employeeId?: ID;
	bonus?: number;
	endWork?: any;
	id: string;
	roleName?: string;
	role?: string;
	tags?: ITag[];
	userOrganizationId?: string;
}
