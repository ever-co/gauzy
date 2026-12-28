import { IAccountingTemplate } from './accounting-template.model';
import { IBasePerTenantEntityModel } from './base-entity.model';
import { IContact } from './contact.model';
import { CurrenciesEnum } from './currency.model';
import { IEmployee } from './employee.model';
import { IFeatureOrganization } from './feature.model';
import { IOrganizationAward } from './organization-award.model';
import { IOrganizationLanguage } from './organization-language.model';
import { IOrganizationSprint } from './organization-sprint.model';
import { ISkill } from './skill-entity.model';
import { ITag, ITaggable } from './tag.model';
import { ITenant } from './tenant.model';
import { IReportOrganization } from './report.model';
import { IRelationalImageAsset } from './image-asset.model';
import {
	IScreenshotCaptureAcknowledgementRecord,
	IScreenshotCaptureSettingInput
} from './screenshot-capture-acknowledgement.util';
import { IUser } from './user.model';

export interface IRegisterAsEmployee {
	registerAsEmployee?: boolean;
	startedWorkOn?: Date;
}

export enum OrganizationPermissionsEnum {
	ALLOW_MANUAL_TIME = 'ALLOW_MANUAL_TIME',
	ALLOW_MODIFY_TIME = 'ALLOW_MODIFY_TIME',
	ALLOW_DELETE_TIME = 'ALLOW_DELETE_TIME',
	ALLOW_FUTURE_DATE = 'FUTURE_DATE_ALLOWED'
}

export enum ListsInputTypeEnum {
	DEPARTMENTS = 'DEPARTMENTS',
	POSITIONS = 'POSITIONS',
	VENDORS = 'VENDORS'
}

/**
 * Which way a duration that is not a whole number of rounding intervals goes: to the interval above, to the one
 * below, or to the closer of the two.
 */
export enum DurationRoundingDirectionEnum {
	UP = 'UP',
	DOWN = 'DOWN',
	NEAREST = 'NEAREST'
}

/**
 * How a client rounds durations in the reports and exports it shows. The API stores the rule and rounds nothing
 * itself, and stored time never changes.
 *
 * A rule is an interval with a direction, set together. Both are null by default, which rounds nothing, and a
 * client reads a rule with either value null as no rounding.
 */
export interface IOrganizationDurationRoundingSetting {
	/** The interval in minutes, one of `DURATION_ROUNDING_INTERVALS` (`@gauzy/constants`). */
	durationRoundingInterval?: number | null;
	durationRoundingDirection?: DurationRoundingDirectionEnum | null;
}

export interface IOrganization
	extends IBasePerTenantEntityModel,
		IRelationalImageAsset,
		IOrganizationAgentSetting,
		IOrganizationTimerSetting,
		IOrganizationDurationRoundingSetting,
		IScreenshotCaptureAcknowledgementRecord,
		ITaggable {
	name: string;
	isDefault: boolean;
	profile_link: string;
	valueDate?: Date;
	totalEmployees: number;
	status?: string;
	// Organization logo Url
	imageUrl?: string;
	banner: string;
	short_description: string;
	client_focus: string;
	show_income?: boolean;
	show_profits?: boolean;
	show_bonuses_paid?: boolean;
	show_total_hours?: boolean;
	show_minimum_project_size?: boolean;
	show_projects_count?: boolean;
	show_clients_count?: boolean;
	show_employees_count?: boolean;
	overview: string;
	skills: ISkill[];
	currency: string;
	/**
	 * The hourly rate billed for the time of a member who has no billing rate of their own: the last link of the price
	 * chain. Null (the default) leaves such time without a price.
	 */
	defaultBillRateValue?: number | null;
	/** The currency of the default billing rate; null prices it in the organization's currency. */
	defaultBillRateCurrency?: CurrenciesEnum | null;
	defaultValueDateType: DefaultValueDateTypeEnum;
	defaultAlignmentType?: string;
	dateFormat?: string;
	brandColor?: string;
	timeZone?: string;
	officialName?: string;
	startWeekOn?: WeekDaysEnum;
	taxId?: string;
	numberFormat?: string;
	bonusType?: BonusTypeEnum;
	bonusPercentage?: number;
	employees?: IEmployee[];
	invitesAllowed?: boolean;
	inviteExpiryPeriod?: number;
	futureDateAllowed?: boolean;
	allowManualTime?: boolean;
	allowModifyTime?: boolean;
	allowDeleteTime?: boolean;
	regionCode?: string;
	requireReason?: boolean;
	requireDescription?: boolean;
	requireProject?: boolean;
	requireTask?: boolean;
	requireClient?: boolean;
	requireTeam?: boolean;
	/** Whether time tracked on a task is filed under the task's project. Off by default. */
	timeFollowsTaskProject?: boolean;
	/** Whether people may track time with the web app's own timer. On by default. */
	allowWebTimer?: boolean;
	/** Whether the desktop timer measures keyboard and mouse activity levels. On by default. */
	measureActivityLevel?: boolean;
	restrictTrackingSwitchToHigherRoles?: boolean;
	/** Whether a private project (`public` false) is kept to its members, managers and `ACCESS_PRIVATE_PROJECTS`. Off by default. */
	enforcePrivateProjects?: boolean;
	/** Whether time logs keep the rates they were recorded at: a rate change without a day prices only new time. */
	timeLogsKeepTheirRates?: boolean | null;
	/** Whether members are asked to turn on two-factor authentication at their next sign-in. Off by default. */
	requireTwoFactor?: boolean;
	/** Whether a member may discard their own running timer. Null counts as allowed. */
	allowDiscardTimer?: boolean | null;
	/** When set, a running timer may be discarded only within this many minutes of its start. Null: no limit. */
	discardTimerWithinMinutes?: number | null;
	/** Whether members may record breaks (time log type BREAK). Off when unset. */
	allowBreaks?: boolean;
	timeFormat?: TimeFormatEnum;
	defaultStartTime?: string;
	defaultEndTime?: string;
	registrationDate?: Date;
	contact: IContact;
	separateInvoiceItemTaxAndDiscount?: boolean;
	organizationSprints?: IOrganizationSprint[];
	minimumProjectSize?: string;
	show_clients?: boolean;
	// "left" and "right" values, used to know where to put currency symbol relative to amount
	currencyPosition?: string;
	website?: string;
	// used in invoice headers to display organization details
	fiscalInformation?: string;
	fiscalStartDate?: Date;
	fiscalEndDate?: Date;
	discountAfterTax?: boolean;
	awards?: IOrganizationAward[];
	languages?: IOrganizationLanguage[];
	featureOrganizations?: IFeatureOrganization[];
	defaultInvoiceEstimateTerms?: string;
	convertAcceptedEstimates?: boolean;
	daysUntilDue?: number;
	/**
	 * Whether the client of an unpaid invoice gets payment reminders by email, before and after its due date. Off
	 * unless the organization turns it on.
	 */
	invoiceRemindersEnabled?: boolean;
	accountingTemplates?: IAccountingTemplate[];
	reportOrganizations?: IReportOrganization[];
	/** Upwork Organization For Gauzy AI*/
	upworkOrganizationId?: string;
	upworkOrganizationName?: string;
	/** The user who last turned screen capture on with an acknowledgement (issue #9872). */
	screenshotCaptureAcknowledgedByUser?: IUser;
}

export interface IOrganizationFindInput extends IBasePerTenantEntityModel {
	id?: string;
	name?: string;
	isDefault?: boolean;
	profile_link?: string;
	valueDate?: Date;
	imageUrl?: string;
	currency?: CurrenciesEnum;
	isActive?: boolean;
	skills?: ISkill[];
	tags?: ITag[];
}

export interface IOrganizationCreateInput
	extends IContact,
		IRegisterAsEmployee,
		IRelationalImageAsset,
		IOrganizationDurationRoundingSetting,
		IScreenshotCaptureSettingInput {
	name: string;
	isDefault?: boolean;
	profile_link?: string;
	valueDate?: Date;
	totalEmployees?: number;
	imageUrl?: string;
	currency: CurrenciesEnum;
	defaultBillRateValue?: number | null;
	defaultBillRateCurrency?: CurrenciesEnum | null;
	client_focus?: string;
	show_income?: boolean;
	show_profits?: boolean;
	show_bonuses_paid?: boolean;
	show_total_hours?: boolean;
	show_minimum_project_size?: boolean;
	show_projects_count?: boolean;
	show_clients_count?: boolean;
	show_employees_count?: boolean;
	defaultValueDateType?: DefaultValueDateTypeEnum;
	standardWorkHoursPerDay?: number;
	dateFormat?: string;
	timeZone?: string;
	officialName?: string;
	startWeekOn?: WeekDaysEnum;
	taxId?: string;
	numberFormat?: string;
	bonusType?: BonusTypeEnum;
	bonusPercentage?: number;
	invitesAllowed?: boolean;
	inviteExpiryPeriod?: number;
	futureDateAllowed?: boolean;
	tags?: ITag[];
	tenant?: ITenant;
	contact?: IContact;
	skills?: ISkill[];
	minimumProjectSize?: string;
	show_clients?: boolean;
	website?: string;
	fiscalInformation?: string;
	defaultInvoiceEstimateTerms?: string;
	convertAcceptedEstimates?: boolean;
	daysUntilDue?: number;
	invoiceRemindersEnabled?: boolean;
	accountingTemplates?: IAccountingTemplate[];

	isImporting?: boolean;
	sourceId?: string;
	userOrganizationSourceId?: string;
	/** Upwork Organization For Gauzy AI*/
	upworkOrganizationId?: string;
	upworkOrganizationName?: string;
}

export interface IOrganizationUpdateInput extends IOrganizationCreateInput {
	id?: string;
	acknowledgeAgentExitLogoutRestriction?: boolean;
}

export enum OrganizationSelectInput {
	id = 'id',
	name = 'name',
	profile_link = 'profile_link',
	valueDate = 'valueDate',
	imageUrl = 'imageUrl',
	currency = 'currency',
	createdAt = 'createdAt',
	updatedAt = 'updatedAt',
	isActive = 'isActive',
	tags = 'tags'
}

/**
 * Enumeration for region codes.
 */
export enum RegionCodeEnum {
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

export enum RegionsEnum {
	'EN' = 'English (United States)',
	'BG' = 'Bulgarian (Bulgaria)',
	'HE' = 'Hebrew (Israel)',
	'RU' = 'Russian (Russia)'
}

export enum DefaultValueDateTypeEnum {
	TODAY = 'TODAY',
	END_OF_MONTH = 'END_OF_MONTH',
	START_OF_MONTH = 'START_OF_MONTH'
}

export enum ProjectBillingEnum {
	RATE = 'RATE',
	FLAT_FEE = 'FLAT_FEE',
	MILESTONES = 'MILESTONES',
	/** Hours or an amount bought per period. The project form does not offer it on its own. */
	RETAINER = 'RETAINER'
}

export enum AlignmentOptions {
	LEFT = 'LEFT',
	RIGHT = 'RIGHT',
	CENTER = 'CENTER'
}

export enum CurrencyPosition {
	LEFT = 'LEFT',
	RIGHT = 'RIGHT'
}

export enum WeekDaysEnum {
	MONDAY = 'MONDAY',
	TUESDAY = 'TUESDAY',
	WEDNESDAY = 'WEDNESDAY',
	THURSDAY = 'THURSDAY',
	FRIDAY = 'FRIDAY',
	SATURDAY = 'SATURDAY',
	SUNDAY = 'SUNDAY'
}

export enum BonusTypeEnum {
	PROFIT_BASED_BONUS = 'PROFIT_BASED_BONUS',
	REVENUE_BASED_BONUS = 'REVENUE_BASED_BONUS'
}

export enum ClientFocusEnum {
	VERY_SMALL_BUSINESSES = 'Very Small Businesses',
	SMALL_BUSINESSES = 'Small Businesses',
	MEDIUM_BUSINESSES = 'Medium Businesses',
	LARGE_BUSINESSES = 'Large Businesses'
}

export enum ProjectOwnerEnum {
	CLIENT = 'CLIENT',
	INTERNAL = 'INTERNAL'
}

export enum MinimumProjectSizeEnum {
	ONE_THOUSAND = '1000+',
	FIVE_THOUSAND = '5000+',
	TEN_THOUSAND = '10000+',
	TWENTY_FIVE_THOUSAND = '25000+',
	FIFTY_THOUSAND = '50000+',
	ONE_HUNDRED_THOUSAND = '100000+'
}

export interface IOrganizationStoreState {
	organization: IOrganization;
	action: CrudActionEnum;
}

export enum CrudActionEnum {
	CREATED = 'CREATED',
	UPDATED = 'UPDATED',
	DELETED = 'DELETED'
}

export enum TimeFormatEnum {
	FORMAT_12_HOURS = 12,
	FORMAT_24_HOURS = 24
}

export enum TimeZoneEnum {
	UTC_TIMEZONE = 'utc',
	ORG_TIMEZONE = 'org',
	MINE_TIMEZONE = 'mine'
}

export interface IKeyValuePair {
	key: string;
	value: boolean | string;
}

export interface IOrganizationAgentSetting {
	allowAgentAppExit?: boolean;
	allowLogoutFromAgentApp?: boolean;
	acknowledgeAgentExitLogoutRestriction?: boolean;
}

export interface IOrganizationTimerSetting {
	allowTrackInactivity?: boolean;
	inactivityTimeLimit?: number;
	activityProofDuration?: number;
	isRemoveIdleTime?: boolean;
	allowScreenshotCapture?: boolean;
	randomScreenshot?: boolean;
	trackOnSleep?: boolean;
	screenshotFrequency?: number;
	enforced?: boolean;
	standardWorkHoursPerDay?: number;
	trackKeyboardMouseActivity?: boolean;
	trackAllDisplays?: boolean;
	allowEmployeeToSeeTrackedData?: boolean;
}
