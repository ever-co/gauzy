import { JoinColumn, JoinTable, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, TransformFnParams } from 'class-transformer';
import {
	IsBoolean,
	IsEnum,
	IsIn,
	IsInt,
	IsNotEmpty,
	IsNumber,
	IsOptional,
	IsString,
	IsUUID,
	Max,
	Min,
	ValidateIf
} from 'class-validator';
import {
	DEFAULT_INVITE_EXPIRY_PERIOD,
	DEFAULT_PROFIT_BASED_BONUS,
	DEFAULT_STANDARD_WORK_HOURS_PER_DAY,
	DURATION_ROUNDING_INTERVALS
} from '@gauzy/constants';
import {
	DefaultValueDateTypeEnum,
	IOrganization,
	WeekDaysEnum,
	CurrencyPosition,
	IContact,
	ITag,
	IInvoice,
	IEmployee,
	IDeal,
	ISkill,
	IPayment,
	IOrganizationSprint,
	IInvoiceEstimateHistory,
	IOrganizationAward,
	IOrganizationLanguage,
	IFeatureOrganization,
	IAccountingTemplate,
	IReportOrganization,
	IImageAsset,
	ID,
	BonusTypeEnum,
	CurrenciesEnum,
	DurationRoundingDirectionEnum,
	IUser
} from '@gauzy/contracts';
import {
	AccountingTemplate,
	Contact,
	Deal,
	Employee,
	FeatureOrganization,
	ImageAsset,
	Invoice,
	InvoiceEstimateHistory,
	OrganizationAward,
	OrganizationLanguage,
	OrganizationSprint,
	Payment,
	ReportOrganization,
	Skill,
	Tag,
	TenantBaseEntity,
	User
} from '../core/entities/internal';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToMany,
	MultiORMManyToOne,
	MultiORMOneToMany
} from './../core/decorators/entity';
import { BILLING_RATE_MAX, billingRateColumn, toNullableBillingRate } from '../shared/pipes';
import { MikroOrmOrganizationRepository } from './repository/mikro-orm-organization.repository';
import { setsDurationRoundingRule } from './duration-rounding-rule';

/**
 * A setting left out of a request is left as it is; one that is sent is checked, `null` included. The time tracking
 * controls' columns hold no null, so `null` is refused as not a boolean rather than failing when it is saved.
 */
const isSent = (_: unknown, value: unknown): boolean => value !== undefined;

@MultiORMEntity('organization', { mikroOrmRepository: () => MikroOrmOrganizationRepository })
export class Organization extends TenantBaseEntity implements IOrganization {
	@ApiProperty({ type: () => String, required: true })
	@IsNotEmpty()
	@IsString()
	@ColumnIndex()
	@MultiORMColumn()
	name: string;

	@ColumnIndex()
	@MultiORMColumn('boolean', { default: false })
	isDefault: boolean;

	@ColumnIndex()
	@MultiORMColumn({ nullable: true })
	profile_link: string;

	@ColumnIndex()
	@MultiORMColumn({ nullable: true })
	banner: string;

	@ColumnIndex()
	@MultiORMColumn({ nullable: true })
	totalEmployees: number;

	@ColumnIndex()
	@MultiORMColumn({ nullable: true })
	short_description: string;

	@ColumnIndex()
	@MultiORMColumn({ nullable: true })
	client_focus: string;

	@ColumnIndex()
	@MultiORMColumn({ nullable: true })
	overview: string;

	@MultiORMColumn({ length: 500, nullable: true })
	imageUrl?: string;

	/**
	 * Currency
	 *
	 * The currency used by the organization, selected from the CurrenciesEnum.
	 */
	@ApiProperty({
		enum: CurrenciesEnum,
		example: CurrenciesEnum.USD,
		required: true,
		description: 'The currency used by the organization, must be one of the CurrenciesEnum values.'
	})
	@IsNotEmpty()
	@IsEnum(CurrenciesEnum)
	@ColumnIndex()
	@MultiORMColumn()
	currency: string;

	/**
	 * The hourly rate billed for the time of a member who has no billing rate of their own: the last link of the price
	 * chain (the member's client rate on the project, the project's client rate, the member's billing rate, then this).
	 * Validated like a member's billing rate; null (the default) leaves such time without a price, as before.
	 */
	@ApiPropertyOptional({ type: () => Number, nullable: true })
	@IsOptional()
	@IsNumber()
	@Max(BILLING_RATE_MAX)
	@Transform(toNullableBillingRate)
	@MultiORMColumn(billingRateColumn())
	defaultBillRateValue?: number | null;

	/** The currency of the default billing rate; null prices it in the organization's currency. */
	@ApiPropertyOptional({ type: () => String, enum: CurrenciesEnum, nullable: true })
	@IsOptional()
	@IsEnum(CurrenciesEnum)
	@MultiORMColumn({ nullable: true })
	defaultBillRateCurrency?: CurrenciesEnum | null;

	@MultiORMColumn({ nullable: true })
	valueDate?: Date;

	/**
	 * Default Value Date Type
	 *
	 * The type of default value for a date field, which can be one of the values from DefaultValueDateTypeEnum.
	 */
	@ApiPropertyOptional({
		enum: DefaultValueDateTypeEnum,
		example: DefaultValueDateTypeEnum.TODAY,
		description: 'The default value date type, can be one of the values from DefaultValueDateTypeEnum.'
	})
	@IsOptional()
	@IsEnum(DefaultValueDateTypeEnum)
	@ColumnIndex()
	@MultiORMColumn({
		type: 'simple-enum',
		nullable: true,
		enum: DefaultValueDateTypeEnum,
		default: DefaultValueDateTypeEnum.TODAY
	})
	defaultValueDateType: DefaultValueDateTypeEnum;

	@MultiORMColumn({ nullable: true })
	defaultAlignmentType?: string;

	@MultiORMColumn({ nullable: true })
	timeZone?: string;

	/**
	 * Region Code
	 *
	 * The code representing a specific region, such as a country or geographical area.
	 */
	@ApiPropertyOptional({
		type: () => String,
		description: 'The code representing a specific region (e.g., country or geographical area).'
	})
	@IsOptional()
	@IsString()
	@MultiORMColumn({ nullable: true })
	regionCode?: string;

	@MultiORMColumn({ nullable: true })
	brandColor?: string;

	@MultiORMColumn({ nullable: true })
	dateFormat?: string;

	@MultiORMColumn({ nullable: true })
	officialName?: string;

	/**
	 * Start Week On
	 *
	 * Specifies which day the week starts on. The value must be one of the days from WeekDaysEnum.
	 */
	@ApiPropertyOptional({
		enum: WeekDaysEnum,
		example: WeekDaysEnum.MONDAY,
		description: 'Specifies which day the week starts on. Must be one of the WeekDaysEnum values.'
	})
	@IsOptional()
	@IsEnum(WeekDaysEnum)
	@MultiORMColumn({ nullable: true })
	startWeekOn?: WeekDaysEnum;

	@MultiORMColumn({ nullable: true })
	taxId?: string;

	@MultiORMColumn({ nullable: true })
	numberFormat?: string;

	@MultiORMColumn({ nullable: true })
	minimumProjectSize?: string;

	/**
	 * Bonus Type
	 *
	 * The type of bonus, which can be one of the values from BonusTypeEnum.
	 */
	@ApiPropertyOptional({
		enum: BonusTypeEnum,
		example: BonusTypeEnum.PROFIT_BASED_BONUS,
		description: 'The type of bonus, can be one of the defined BonusTypeEnum values.'
	})
	@IsOptional()
	@IsEnum(BonusTypeEnum)
	@MultiORMColumn({ nullable: true })
	bonusType?: BonusTypeEnum;

	/**
	 * Bonus Percentage
	 *
	 * The percentage of profit-based bonus (between 0 and 100).
	 */
	@ApiPropertyOptional({
		type: () => Number,
		example: DEFAULT_PROFIT_BASED_BONUS,
		description: 'The percentage of profit-based bonus, must be between 0 and 100.'
	})
	@IsOptional()
	@IsNumber()
	@Min(0)
	@Max(100)
	@MultiORMColumn({ nullable: true })
	bonusPercentage?: number;

	@MultiORMColumn({ nullable: true, default: true })
	invitesAllowed?: boolean;

	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ nullable: true })
	show_income?: boolean;

	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ nullable: true })
	show_profits?: boolean;

	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ nullable: true })
	show_bonuses_paid?: boolean;

	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ nullable: true })
	show_total_hours?: boolean;

	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ nullable: true })
	show_minimum_project_size?: boolean;

	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ nullable: true })
	show_projects_count?: boolean;

	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ nullable: true })
	show_clients_count?: boolean;

	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ nullable: true })
	show_clients?: boolean;

	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ nullable: true })
	show_employees_count?: boolean;

	/**
	 * Default Organization Invite Expiry Period
	 *
	 * The default period (in days) after which an organization invite expires.
	 */
	@ApiPropertyOptional({
		type: () => Number,
		example: DEFAULT_INVITE_EXPIRY_PERIOD,
		description: 'The default invite expiry period in days.'
	})
	@IsOptional()
	@Transform(({ value }: TransformFnParams) => parseInt(value, 10), { toClassOnly: true })
	@MultiORMColumn({ nullable: true })
	inviteExpiryPeriod?: number;

	@MultiORMColumn({ nullable: true })
	fiscalStartDate?: Date;

	@MultiORMColumn({ nullable: true })
	fiscalEndDate?: Date;

	@MultiORMColumn({ nullable: true })
	registrationDate?: Date;

	@MultiORMColumn({ nullable: true })
	futureDateAllowed?: boolean;

	/**
	 * Indicates whether manual time entry is allowed for time tracking.
	 *
	 * @column
	 * @default true
	 * @type boolean
	 */
	@MultiORMColumn({ default: true })
	allowManualTime?: boolean;

	/**
	 * Indicates whether modification of time entries is allowed for time tracking.
	 *
	 * @column
	 * @default true
	 * @type boolean
	 */
	@MultiORMColumn({ default: true })
	allowModifyTime?: boolean;

	/**
	 * Indicates whether deletion of time entries is allowed for time tracking.
	 *
	 * @column
	 * @default true
	 * @type boolean
	 */
	@MultiORMColumn({ default: true })
	allowDeleteTime?: boolean;

	@MultiORMColumn({ default: true })
	allowTrackInactivity?: boolean;

	@MultiORMColumn({ default: 10 })
	inactivityTimeLimit?: number;

	@MultiORMColumn({ default: 1 })
	activityProofDuration?: number;

	@MultiORMColumn({ default: false })
	requireReason?: boolean;

	@MultiORMColumn({ default: false })
	requireDescription?: boolean;

	@MultiORMColumn({ default: false })
	requireProject?: boolean;

	@MultiORMColumn({ default: false })
	requireTask?: boolean;

	@MultiORMColumn({ default: false })
	requireClient?: boolean;

	/**
	 * Whether a new time entry must name a team. The server checks timer starts and time recorded by hand, not stops
	 * or edits of existing logs. It fills the team for an employee in exactly one active team of the organization, and
	 * otherwise refuses the entry. What the desktop timer and the agent start or upload is never refused.
	 */
	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ default: false })
	requireTeam?: boolean;

	/**
	 * Whether time tracked on a task is filed under the task's project, whatever project the entry named. Off by
	 * default, as before the setting.
	 */
	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@ValidateIf(isSent)
	@IsBoolean()
	@MultiORMColumn({ default: false })
	timeFollowsTaskProject?: boolean;

	/** Whether people may track time with the web app's own timer. On by default, as before the setting. */
	@ApiPropertyOptional({ type: () => Boolean, default: true })
	@ValidateIf(isSent)
	@IsBoolean()
	@MultiORMColumn({ default: true })
	allowWebTimer?: boolean;

	/**
	 * Whether the desktop timer measures keyboard and mouse activity levels. On by default, as before the setting;
	 * off, a slot's counts are dropped and the slot is marked as not measured.
	 */
	@ApiPropertyOptional({ type: () => Boolean, default: true })
	@ValidateIf(isSent)
	@IsBoolean()
	@MultiORMColumn({ default: true })
	measureActivityLevel?: boolean;

	/**
	 * Whether only someone of a higher role may turn a person's time tracking on or off: an admin for anyone (another
	 * admin and themselves included), a manager for the members of their teams, never for themselves or another
	 * manager. Off by default, as it was before the setting: whoever may edit the employee or the membership may switch it.
	 */
	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ default: false })
	restrictTrackingSwitchToHigherRoles?: boolean;

	/**
	 * Whether the API keeps a private project (`public` is false) to its members and managers and to those who hold
	 * `ACCESS_PRIVATE_PROJECTS`: no project read lists it or answers it to anyone else, and they cannot edit it. A
	 * project whose `public` is unset counts as public. Off by default, as it was before the setting: every project of
	 * the organization is listed to whoever may view projects.
	 */
	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ default: false })
	enforcePrivateProjects?: boolean;

	/**
	 * Whether the organization's time logs keep the rates they were recorded at. On, a rate change without a day
	 * prices only the time recorded from then on, and a change with a day re-prices the time from that day. Off (empty)
	 * by default, as before the setting: a rate change without a day prices all the time already tracked.
	 */
	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ nullable: true })
	timeLogsKeepTheirRates?: boolean;

	/**
	 * Whether members are asked to turn on two-factor authentication: a sign-in of a member without it says so
	 * (`twoFactorSetupRequired`), and the client takes them to the setup. Off by default, so that no member is asked
	 * for a code an app they use cannot take yet.
	 */
	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ default: false })
	requireTwoFactor?: boolean;

	/**
	 * Whether a member may discard their own running timer, which removes the run instead of keeping it. On by
	 * default, and a null value counts as allowed.
	 */
	@ApiPropertyOptional({ type: () => Boolean, default: true })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ nullable: true, default: true })
	allowDiscardTimer?: boolean;

	/**
	 * When set, a running timer may be discarded only within this many minutes of its start. No limit by default.
	 */
	@ApiPropertyOptional({ type: () => Number, minimum: 1, maximum: 1440 })
	@IsOptional()
	@IsInt()
	@Min(1)
	@Max(1440)
	@MultiORMColumn({ nullable: true })
	discardTimerWithinMinutes?: number;

	/**
	 * Whether members may record breaks: time logs of type BREAK, taken from the timer or added by hand, which never count
	 * as worked, billable or invoiced time. Off when unset, as before the setting existed: a break is then refused.
	 */
	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ nullable: true, default: false })
	allowBreaks?: boolean;

	@MultiORMColumn({ default: 12 })
	timeFormat?: 12 | 24;

	/**
	 * The interval, in minutes, a client rounds each duration to in the reports and exports it shows: one of
	 * `DURATION_ROUNDING_INTERVALS`. The API stores the rule and rounds nothing itself. Null, the default, means no rounding.
	 */
	@ApiPropertyOptional({
		type: () => Number,
		enum: [...DURATION_ROUNDING_INTERVALS],
		nullable: true,
		description:
			'Minutes a client rounds each duration to in reports and exports, set with a direction; null means no rounding'
	})
	@ValidateIf(setsDurationRoundingRule)
	@IsIn(DURATION_ROUNDING_INTERVALS)
	@MultiORMColumn({ nullable: true })
	durationRoundingInterval?: number | null;

	/** Which way a client rounds a duration to that interval: up, down or to the nearest. Null, the default, means none. */
	@ApiPropertyOptional({
		enum: DurationRoundingDirectionEnum,
		nullable: true,
		description: 'Which way a client rounds a duration to the interval, set with it; null means no rounding'
	})
	@ValidateIf(setsDurationRoundingRule)
	@IsEnum(DurationRoundingDirectionEnum)
	@MultiORMColumn({ nullable: true })
	durationRoundingDirection?: DurationRoundingDirectionEnum | null;

	@MultiORMColumn({ nullable: true })
	separateInvoiceItemTaxAndDiscount?: boolean;

	@MultiORMColumn({ nullable: true })
	website?: string;

	@MultiORMColumn({ nullable: true })
	fiscalInformation?: string;

	@MultiORMColumn({ default: CurrencyPosition.LEFT })
	currencyPosition?: string;

	@MultiORMColumn({ nullable: true })
	discountAfterTax?: boolean;

	@MultiORMColumn({ nullable: true })
	defaultStartTime?: string;

	@MultiORMColumn({ nullable: true })
	defaultEndTime?: string;

	@MultiORMColumn({ nullable: true })
	defaultInvoiceEstimateTerms?: string;

	@MultiORMColumn({ nullable: true })
	convertAcceptedEstimates?: boolean;

	@MultiORMColumn({ nullable: true })
	daysUntilDue?: number;

	/**
	 * Whether the client of an unpaid invoice gets payment reminders by email: three days before the due date, then one,
	 * seven and fourteen days after it, while the invoice is not fully paid. Off by default: nothing is emailed to a
	 * client until the organization turns it on.
	 */
	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ default: false })
	invoiceRemindersEnabled?: boolean;

	@MultiORMColumn({ default: false })
	isRemoveIdleTime?: boolean;

	/**
	 * Whether the desktop apps take screenshots for this organization's members.
	 *
	 * A new organization starts with it off (issue #9872, see `newOrganizationAllowsScreenshotCapture`), and
	 * turning it on for an EEA/UK organization takes the admin's acknowledgement. The column default stays
	 * `true` on purpose: changing it would not change existing rows, and every path that creates an
	 * organization states the value (the create handler, the client-invite acceptance and the demo seeds).
	 */
	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ default: true })
	allowScreenshotCapture?: boolean;

	/**
	 * When screen capture was last turned on with the admin's acknowledgement (issue #9872).
	 *
	 * Written by the server in the same write that turns capture on, never from a request body. Kept when
	 * capture is turned off: it is the record of the last acknowledgement, and turning capture on again asks
	 * again and overwrites it. The activity log keeps every acknowledgement.
	 */
	@ApiPropertyOptional({ type: () => Date, readOnly: true })
	@MultiORMColumn({ nullable: true })
	screenshotCaptureAcknowledgedAt?: Date;

	/** Upwork Organization ID */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ nullable: true })
	upworkOrganizationId?: string;

	/** Upwork Organization Name */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ nullable: true })
	upworkOrganizationName?: string;

	/**
	 * Indicates whether random screenshots are enabled. Defaults to false if not provided.
	 */
	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ nullable: true, default: false })
	randomScreenshot?: boolean;

	/**
	 * Indicates whether tracking is enabled during sleep.
	 */
	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ nullable: true, default: false })
	trackOnSleep?: boolean;

	/**
	 * Specifies the frequency of capturing screenshots. Defaults to 10 if not provided.
	 */
	@ApiPropertyOptional({ type: () => Number })
	@IsOptional()
	@IsNumber()
	@MultiORMColumn({ type: 'numeric', default: 10 })
	screenshotFrequency?: number;

	/**
	 * Indicates whether a certain rule or behavior is enforced. Defaults to false if not provided.
	 */
	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ nullable: true, default: false })
	enforced?: boolean;

	/**
	 * Standard work hours per day for the organization.
	 */
	@ApiPropertyOptional({
		type: () => Number,
		description: 'Standard work hours per day for the organization',
		minimum: 1,
		maximum: 24
	})
	@IsOptional()
	@IsNumber()
	@Max(24, { message: 'Standard work hours per day cannot exceed 24 hours' })
	@Min(1, { message: 'Standard work hours per day must be at least 1 hour' })
	@MultiORMColumn({ nullable: true, default: DEFAULT_STANDARD_WORK_HOURS_PER_DAY })
	standardWorkHoursPerDay?: number;

	/**
	 * Agent Settings
	 */

	/**
	 * Indicates whether employees can exit the Agent app.
	 *
	 * @column
	 * @default true
	 * @type boolean
	 */
	@ApiPropertyOptional({
		type: () => Boolean,
		description:
			'Allow employees to exit the Agent app. When disabled, the exit option will be blocked in the Agent app.',
		example: true
	})
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ default: true })
	allowAgentAppExit?: boolean;

	/**
	 * Indicates whether employees can logout from the Agent app.
	 *
	 * @column
	 * @default true
	 * @type boolean
	 */
	@ApiPropertyOptional({
		type: () => Boolean,
		description:
			'Allow employees to logout from the Agent app. When disabled, the logout option will be blocked in the Agent app.',
		example: true
	})
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ default: true })
	allowLogoutFromAgentApp?: boolean;

	/**
	 * Timer Settings
	 */

	/**
	 * Indicates whether keyboard and mouse activity tracking is enabled.
	 *
	 * @column
	 * @default false
	 * @type boolean
	 */
	@ApiPropertyOptional({
		type: () => Boolean,
		description: 'Enable comprehensive keyboard and mouse activity tracking for detailed productivity insights.',
		example: false
	})
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ default: false })
	trackKeyboardMouseActivity?: boolean;

	/**
	 * Indicates whether tracking should include all displays or just the primary one.
	 *
	 * @column
	 * @default false
	 * @type boolean
	 */
	@ApiPropertyOptional({
		type: () => Boolean,
		description: 'Track all displays instead of just the primary display. Useful for multi-monitor setups.',
		example: false
	})
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ default: true })
	trackAllDisplays?: boolean;

	/**
	 * Indicates whether employees can see their own tracked data.
	 *
	 * @column
	 * @default true
	 * @type boolean
	 */
	@ApiPropertyOptional({
		type: () => Boolean,
		description:
			'Allow employees to see their own tracked data (screenshots, activity, app/url history, time logs).',
		example: true
	})
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ default: true })
	allowEmployeeToSeeTrackedData?: boolean;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/
	// Contact
	@MultiORMManyToOne(() => Contact, (it) => it.organization, {
		/** Indicates if the relation column value can be nullable or not. */
		nullable: true,

		/** Database cascade action on delete. */
		onDelete: 'SET NULL'
	})
	contact: IContact;

	@RelationId((it: Organization) => it.contact)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	contactId?: ID;

	/**
	 * ImageAsset
	 */
	@MultiORMManyToOne(() => ImageAsset, {
		/** Indicates if the relation column value can be nullable or not. */
		nullable: true,

		/** Database cascade action on delete. */
		onDelete: 'SET NULL',

		/** Eager relations are always loaded automatically when relation's owner entity is loaded using find* methods. */
		eager: true
	})
	@JoinColumn()
	image?: IImageAsset;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: Organization) => it.image)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	imageId?: ID;

	/**
	 * The user who last turned screen capture on with an acknowledgement (issue #9872).
	 *
	 * Releases rather than cascades: the acknowledgement is history, and the organization outlives the
	 * admin's account (the activity log entry keeps the user's ID).
	 */
	@MultiORMManyToOne(() => User, {
		/** Indicates if the relation column value can be nullable or not. */
		nullable: true,

		/** Database cascade action on delete. */
		onDelete: 'SET NULL'
	})
	@JoinColumn()
	screenshotCaptureAcknowledgedByUser?: IUser;

	/** The user `screenshotCaptureAcknowledgedByUser` names. Written by the server only. */
	@ApiPropertyOptional({ type: () => String, readOnly: true })
	@RelationId((it: Organization) => it.screenshotCaptureAcknowledgedByUser)
	@MultiORMColumn({ nullable: true, relationId: true })
	screenshotCaptureAcknowledgedByUserId?: ID;

	/*
	|--------------------------------------------------------------------------
	| @OneToMany
	|--------------------------------------------------------------------------
	*/

	@MultiORMOneToMany(() => Invoice, (invoice) => invoice.fromOrganization)
	@JoinColumn()
	invoices?: IInvoice[];

	@MultiORMOneToMany(() => Employee, (employee) => employee.organization)
	@JoinColumn()
	employees?: IEmployee[];

	@MultiORMOneToMany(() => Deal, (deal) => deal.organization)
	@JoinColumn()
	deals?: IDeal[];

	@MultiORMOneToMany(() => OrganizationAward, (award) => award.organization)
	@JoinColumn()
	awards?: IOrganizationAward[];

	@MultiORMOneToMany(() => OrganizationLanguage, (language) => language.organization)
	@JoinColumn()
	languages?: IOrganizationLanguage[];

	@MultiORMOneToMany(() => FeatureOrganization, (featureOrganization) => featureOrganization.organization)
	featureOrganizations?: IFeatureOrganization[];

	@MultiORMOneToMany(() => Payment, (payment) => payment.organization, {
		onDelete: 'SET NULL'
	})
	@JoinColumn()
	payments?: IPayment[];

	@MultiORMOneToMany(() => OrganizationSprint, (sprint) => sprint.organization)
	@JoinColumn()
	organizationSprints?: IOrganizationSprint[];

	@MultiORMOneToMany(() => InvoiceEstimateHistory, (invoiceEstimateHistory) => invoiceEstimateHistory.organization, {
		onDelete: 'SET NULL'
	})
	@JoinColumn()
	invoiceEstimateHistories?: IInvoiceEstimateHistory[];

	@MultiORMOneToMany(() => AccountingTemplate, (accountingTemplate) => accountingTemplate.organization, {
		onDelete: 'SET NULL'
	})
	@JoinColumn()
	accountingTemplates?: IAccountingTemplate[];

	@MultiORMOneToMany(() => ReportOrganization, (reportOrganization) => reportOrganization.organization)
	@JoinColumn()
	reportOrganizations?: IReportOrganization[];

	/*
	|--------------------------------------------------------------------------
	| @ManyToMany
	|--------------------------------------------------------------------------
	*/
	// Organization Tags
	@MultiORMManyToMany(() => Tag, (it) => it.organizations, {
		onUpdate: 'CASCADE',
		onDelete: 'CASCADE',
		owner: true,
		pivotTable: 'tag_organization',
		joinColumn: 'organizationId',
		inverseJoinColumn: 'tagId'
	})
	@JoinTable({
		name: 'tag_organization'
	})
	tags?: ITag[];

	/**
	 * Organization Skills
	 */
	@MultiORMManyToMany(() => Skill, (skill) => skill.organizations, {
		onUpdate: 'CASCADE',
		onDelete: 'CASCADE'
	})
	skills: ISkill[];
}
