import { IViewer } from './advanced-access.model';
import { ActorTypeEnum, IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import {
	IQuestionBounds,
	IQuestionOption,
	IQuestionRatingScale,
	QuestionSetText,
	QuestionType
} from './question-set.model';
import { IRecordRef, IRecordType, IRecordTypeLabels, RecordTypeScopeEnum } from './record-type.model';
import { IRule } from './rule.model';

/**
 * Custom fields and forms: what an administrator adds to a record type without code, and the record types they create.
 *
 * A customization belongs to a record type of the platform's registry, named by its key. It is a draft until it is
 * published and is never deleted while it holds values. Conditions are not part of these shapes: they are rows of the
 * platform's `rule` table owned by the rule, layout or action, and travel with it as `conditions` where it is read.
 *
 * The code-declared `customFields` relations of employees, projects and tags are another thing and stay as they are.
 */

/* -------------------------------------------------------------------------------------------------
 * Names and limits
 * ---------------------------------------------------------------------------------------------- */

/** What the path of a custom field starts with in a filter, a sort, a column or a rule: `cf.<key>`. */
export const CUSTOM_FIELD_PATH_PREFIX = 'cf.';

/** What the key of a record type created without code starts with in the record type registry: `custom:<key>`. */
export const CUSTOM_RECORD_TYPE_KEY_PREFIX = 'custom:';

/** The caps of custom fields and forms, in one place, so the API and the screens agree on them. */
export const CUSTOM_FIELD_LIMITS = {
	/** Length of a field, option or action key (`varchar(64)`). */
	keyLength: 64,
	/** Length of the key of a custom record type: with its prefix it fits a `recordType` column (`varchar(64)`). */
	recordTypeKeyLength: 57,
	fieldsPerRecordType: 300,
	optionsPerField: 2000,
	/** Values one field of one record may hold. */
	valuesPerField: 500,
	rulesPerRecordType: 100,
	layoutsPerRecordType: 50,
	columnsPerSection: 4,
	actionsPerRecordType: 30,
	customRecordTypesPerTenant: 200,
	/** Digits after the point of a decimal, percentage or money value (`numeric(28,9)`). */
	precision: 9
} as const;

/** The permissions the custom fields plugin contributes. */
export const CUSTOM_FIELD_PERMISSIONS = {
	CUSTOM_FIELDS_MANAGE: 'CUSTOM_FIELDS_MANAGE',
	FORM_LAYOUTS_MANAGE: 'FORM_LAYOUTS_MANAGE',
	FORM_ACTIONS_MANAGE: 'FORM_ACTIONS_MANAGE',
	CUSTOM_RECORD_TYPES_MANAGE: 'CUSTOM_RECORD_TYPES_MANAGE',
	CUSTOMIZATION_PACKAGES_MANAGE: 'CUSTOMIZATION_PACKAGES_MANAGE',
	CUSTOM_FIELD_HISTORY_VIEW: 'CUSTOM_FIELD_HISTORY_VIEW',
	RECORD_TEMPLATES_SHARE: 'RECORD_TEMPLATES_SHARE',
	/** Grants nothing on a deployment whose script switch is off. */
	CUSTOM_FIELD_SCRIPTS_MANAGE: 'CUSTOM_FIELD_SCRIPTS_MANAGE'
} as const;

export type CustomFieldPermission = (typeof CUSTOM_FIELD_PERMISSIONS)[keyof typeof CUSTOM_FIELD_PERMISSIONS];

/** A text in several languages, by language code such as `en` or `fr`. */
export type CustomizationText = QuestionSetText;

/** Where a customization is in its life. */
export enum CustomizationStatus {
	/** Seen in previews only; nothing of it is enforced. */
	DRAFT = 'DRAFT',
	PUBLISHED = 'PUBLISHED',
	/** Out of new forms and no longer required; its values stay readable. */
	DEPRECATED = 'DEPRECATED',
	ARCHIVED = 'ARCHIVED'
}

/** Where a customization comes from. Only one a person made is edited directly; the others change through overrides. */
export enum CustomizationSource {
	USER = 'USER',
	/** Shipped by a loaded plugin. */
	PLUGIN = 'PLUGIN',
	/** A relation a plugin declares in code, listed read-only. */
	CODE = 'CODE',
	/** Created by the import of a customization package. */
	PACKAGE = 'PACKAGE'
}

/* -------------------------------------------------------------------------------------------------
 * Field definitions
 * ---------------------------------------------------------------------------------------------- */

/** The types a custom field holds: the types a question is answered in, and those only a record needs. */
export const CustomFieldType = {
	...QuestionType,
	/** Formatted text, sanitized when it is written and when it is shown. */
	FORMATTED_TEXT: 'FORMATTED_TEXT',
	PERCENTAGE: 'PERCENTAGE',
	/** An amount and its currency. */
	MONEY: 'MONEY',
	/** A length of time, kept in seconds. */
	DURATION: 'DURATION',
	/** One record of one of the field's target types. */
	RECORD: 'RECORD',
	/** Several records of the field's target types. */
	RECORDS: 'RECORDS',
	/** One record of the type chosen in another field. */
	RECORD_OF_CHOSEN_TYPE: 'RECORD_OF_CHOSEN_TYPE',
	/** An employee or another user of the organization. */
	PERSON: 'PERSON',
	TEAM: 'TEAM',
	IMAGE: 'IMAGE',
	/** A signature drawn by hand. */
	SIGNATURE: 'SIGNATURE',
	/** A color written `#RRGGBB`. */
	COLOR: 'COLOR',
	/** An address, coordinates, or both. */
	LOCATION: 'LOCATION',
	/** Rows of a child record type, edited inside the record and saved with it. */
	LINES: 'LINES',
	/** Computed from the record by a formula. */
	FORMULA: 'FORMULA',
	/** Computed from related records or tracked time. */
	ROLL_UP: 'ROLL_UP',
	/** The next number of a numbering series, taken at the record's first save. */
	AUTO_NUMBER: 'AUTO_NUMBER'
} as const;

/** A type a custom field holds. */
export type CustomFieldType = (typeof CustomFieldType)[keyof typeof CustomFieldType];

/** The types the system fills in: nobody writes their values. */
export const COMPUTED_CUSTOM_FIELD_TYPES: readonly CustomFieldType[] = [
	CustomFieldType.FORMULA,
	CustomFieldType.ROLL_UP,
	CustomFieldType.AUTO_NUMBER
];

/** Which currency a money field is in. */
export enum CustomFieldCurrencyMode {
	/** The one currency its configuration names. */
	FIXED = 'FIXED',
	/** The currency of the record's organization. */
	ORGANIZATION = 'ORGANIZATION',
	/** The currency chosen with each value. */
	PER_VALUE = 'PER_VALUE'
}

/** The unit a duration is typed and shown in; it is kept in seconds whatever the unit. */
export enum CustomFieldDurationUnit {
	MINUTES = 'MINUTES',
	HOURS = 'HOURS',
	DAYS = 'DAYS'
}

/** Among which records a unique value may be held once. */
export enum CustomFieldUniqueScope {
	ORGANIZATION = 'ORGANIZATION',
	TENANT = 'TENANT'
}

/** One option of a choice field; the options are offered in their order. */
export interface ICustomFieldOption extends IQuestionOption {
	/** The color of its badge, written `#RRGGBB`. */
	readonly color?: string;
	readonly isDefault?: boolean;
	/** No longer offered; records that hold it keep showing it. */
	readonly isArchived?: boolean;
}

/** A day counted from the day a value is checked: `-30` is thirty days ago, `0` is today. */
export interface ICustomFieldRelativeDay {
	readonly daysFromToday: number;
}

/** The limits a value keeps: those of a question, and days relative to today for a date. */
export interface ICustomFieldBounds extends Omit<IQuestionBounds, 'min' | 'max'> {
	readonly min?: IQuestionBounds['min'] | ICustomFieldRelativeDay;
	readonly max?: IQuestionBounds['max'] | ICustomFieldRelativeDay;
}

/**
 * Which records a picker offers or a roll-up reads, as the platform's list filter: field path to operator to operand,
 * `{ status: { eq: 'ACTIVE' } }` for `filter[status][eq]=ACTIVE`.
 */
export type CustomFieldRecordFilter = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/** How a roll-up folds the records it reads into one value. */
export enum CustomFieldRollUpAggregate {
	COUNT = 'COUNT',
	DISTINCT_COUNT = 'DISTINCT_COUNT',
	SUM = 'SUM',
	AVERAGE = 'AVERAGE',
	MINIMUM = 'MINIMUM',
	MAXIMUM = 'MAXIMUM',
	EARLIEST = 'EARLIEST',
	LATEST = 'LATEST'
}

/** A roll-up over the records related to the record. */
export interface ICustomFieldRecordRollUp {
	readonly source: 'RELATED_RECORDS';
	/** The relation read, by the name the record type registry gives it. */
	readonly relation: string;
	readonly aggregate: CustomFieldRollUpAggregate;
	/** The field folded; a count needs none. */
	readonly fieldPath?: string;
	readonly filter?: CustomFieldRecordFilter;
}

/** The period a tracked-time roll-up covers. */
export enum CustomFieldRollUpPeriod {
	THIS_WEEK = 'THIS_WEEK',
	THIS_MONTH = 'THIS_MONTH',
	/** The last `periodDays` days, today included. */
	LAST_DAYS = 'LAST_DAYS'
}

/** A roll-up of the time tracked on the record. */
export interface ICustomFieldTrackedTimeRollUp {
	readonly source: 'TRACKED_TIME';
	/** The hours, or their cost from the employees' rates. */
	readonly measure: 'HOURS' | 'COST';
	readonly period: CustomFieldRollUpPeriod;
	/** How many days, for `LAST_DAYS`. */
	readonly periodDays?: number;
}

/** What a roll-up field computes. */
export type CustomFieldRollUp = ICustomFieldRecordRollUp | ICustomFieldTrackedTimeRollUp;

/** What a field's type asks for; each part applies to the types it names. */
export interface ICustomFieldConfig {
	readonly bounds?: ICustomFieldBounds;

	/** The most digits after the point of a decimal, percentage or money value, 0 to 9. */
	readonly precision?: number;

	readonly currencyMode?: CustomFieldCurrencyMode;
	/** The currency of a `FIXED` money field, as its ISO 4217 code. */
	readonly currency?: string;

	readonly durationUnit?: CustomFieldDurationUnit;
	readonly ratingScale?: IQuestionRatingScale;

	/** The options of a single or multiple choice. */
	readonly options?: readonly ICustomFieldOption[];

	/** The record types a reference may point at. */
	readonly targetRecordTypes?: readonly string[];
	/** The records of those types a picker offers. */
	readonly targetFilter?: CustomFieldRecordFilter;
	/** For `RECORD_OF_CHOSEN_TYPE`, the path of the field whose value names the record type. */
	readonly targetTypeFieldPath?: string;

	/** The file name extensions a file field accepts, without the dot; empty accepts what the platform does. */
	readonly fileExtensions?: readonly string[];
	readonly maxFileSizeMb?: number;

	/** The child record type of a lines field. */
	readonly lineRecordType?: string;

	/** The formula of a formula field. */
	readonly formula?: string;
	/** A script in place of the formula, on a self-hosted deployment whose operator switched scripts on. */
	readonly script?: string;
	readonly rollUp?: CustomFieldRollUp;
	/** The numbering series of an auto-number field. */
	readonly seriesKey?: string;
}

/** What a field starts with: a value, or a formula computed when the form opens. */
export type CustomFieldDefault = { readonly value: CustomFieldValue } | { readonly formula: string };

/** How a field behaves; a switch left out is off. */
export interface ICustomFieldBehavior {
	readonly required?: boolean;
	readonly unique?: boolean;
	/** For a unique field; the organization when left out. */
	readonly uniqueScope?: CustomFieldUniqueScope;
	readonly readOnly?: boolean;
	/** Fixed after the record's first save. */
	readonly setOnce?: boolean;
	/** Left empty when a record is duplicated. */
	readonly noCopy?: boolean;
	readonly nonNegative?: boolean;
	readonly default?: CustomFieldDefault;

	/** Shown as a column of the type's lists. */
	readonly list?: boolean;
	readonly filter?: boolean;
	readonly sort?: boolean;
	/** Found by global search and by the pickers of its record type. */
	readonly search?: boolean;
	readonly quickEntry?: boolean;
	readonly hideInPrint?: boolean;

	/** Each change is kept with its old and new value and its source. */
	readonly history?: boolean;
	/** Changes show on the record's timeline. */
	readonly timeline?: boolean;
	/** Each user may set a default of their own. */
	readonly userDefaultAllowed?: boolean;
}

/** A custom field of a record type. */
export interface ICustomFieldDefinition extends IBasePerTenantAndOrganizationEntityModel {
	recordType: string;

	/**
	 * What its value is kept and named under: a letter, then letters, digits or `_`. It can change until the field is
	 * first published, is unique within the record type and is never given to another field.
	 */
	key: string;
	labels: CustomizationText;
	description?: string | null;
	helpTexts?: CustomizationText | null;
	placeholder?: string | null;

	type: CustomFieldType;
	config: ICustomFieldConfig;
	behavior: ICustomFieldBehavior;

	/** The group of fields it is listed under. */
	groupKey?: string | null;
	position: number;

	/** The permission it takes to see its values; empty for everyone who may view the record. */
	viewPermission?: string | null;
	/** The permission it takes to change its values; empty for everyone who may edit the record. */
	editPermission?: string | null;

	/** The organizations it applies to; empty for every organization of the tenant. */
	organizationIds?: ID[] | null;

	status: CustomizationStatus;
	source: CustomizationSource;
	/** The plugin or package it comes from. */
	sourceRef?: string | null;
	/** The field it took over from, after a change of type. */
	replacesFieldId?: ID | null;
	publishedAt?: Date | null;
	deprecatedAt?: Date | null;
	/** Raised by every change; a write that names an older version is refused as stale. */
	version: number;
}

/* -------------------------------------------------------------------------------------------------
 * Overrides of standard fields, and rules
 * ---------------------------------------------------------------------------------------------- */

/**
 * A change of a field the platform declares itself: never of its type, and it may make the field required but not
 * optional or editable.
 */
export interface ICustomFieldOverride extends IBasePerTenantAndOrganizationEntityModel {
	recordType: string;
	fieldPath: string;
	labels?: CustomizationText | null;
	helpTexts?: CustomizationText | null;
	position?: number | null;
	hidden?: boolean | null;
	required?: boolean | null;
	defaultValue?: CustomFieldDefault | null;
	/** Shown as a column of the type's lists until a person chooses otherwise. */
	listDefault?: boolean | null;
	/** Offered as a filter of the type's lists until a person chooses otherwise. */
	filterDefault?: boolean | null;
	/** For a field whose type lets a tenant name its options. */
	options?: readonly ICustomFieldOption[] | null;
	organizationIds?: ID[] | null;
	status: CustomizationStatus;
}

/** What a rule does to its target while its conditions, or its formula, hold. */
export enum CustomFieldRuleKind {
	VISIBLE = 'VISIBLE',
	REQUIRED = 'REQUIRED',
	READ_ONLY = 'READ_ONLY',
	/** Offers a subset of a choice field's options. */
	OPTIONS = 'OPTIONS',
	/** Offers a subset of the records a reference may point at. */
	REFERENCE_FILTER = 'REFERENCE_FILTER',
	COPY_FROM = 'COPY_FROM',
	DEFAULT = 'DEFAULT',
	/** The record is valid only while they hold. */
	VALIDATE = 'VALIDATE',
	/** Collapses or hides a section. */
	SECTION = 'SECTION'
}

/** When a value is copied from a referenced record. */
export enum CustomFieldCopyMode {
	/** Each time another record is chosen. */
	ON_SELECT = 'ON_SELECT',
	/** When another record is chosen and the field is empty. */
	WHEN_EMPTY = 'WHEN_EMPTY',
	/** Always: a change of the referenced record reaches the field. */
	IN_SYNC = 'IN_SYNC'
}

/** What a rule of its kind needs besides its conditions. */
export interface ICustomFieldRuleConfig {
	/** For `OPTIONS`, the keys of the options offered. */
	readonly optionKeys?: readonly string[];
	/** For `REFERENCE_FILTER`; an operand `{ field: '<path>' }` is the record's own value of that field. */
	readonly filter?: CustomFieldRecordFilter;
	/** For `COPY_FROM`, the reference to read, the field of its record and when. */
	readonly copy?: {
		readonly referencePath: string;
		readonly fieldPath: string;
		readonly mode: CustomFieldCopyMode;
	};
	/** For `DEFAULT`. */
	readonly default?: CustomFieldDefault;
	/** For `VALIDATE`, what the form says when the record is not valid. */
	readonly messages?: CustomizationText;
	/** For `SECTION`. */
	readonly section?: 'COLLAPSED' | 'HIDDEN';
}

/** A rule of a record type. It holds while its conditions do, or while its formula is true. */
export interface ICustomFieldRule extends IBasePerTenantAndOrganizationEntityModel {
	recordType: string;
	kind: CustomFieldRuleKind;
	/** The path of a field, or the key of a section. */
	target: string;
	/** A yes-or-no formula, in place of conditions. */
	formula?: string | null;
	config?: ICustomFieldRuleConfig | null;
	/** The one layout it applies to; empty for every layout. */
	layoutId?: ID | null;
	position: number;
	status: CustomizationStatus;
	/** The paths it reads, resolved when it is saved: a change of one of them evaluates it again. */
	dependsOn?: readonly string[] | null;
	conditions?: IRule[];
}

/* -------------------------------------------------------------------------------------------------
 * Form layouts and form actions
 * ---------------------------------------------------------------------------------------------- */

/** Which form a layout arranges. */
export enum FormLayoutKind {
	/** The form that creates, edits and shows a record. */
	MAIN = 'MAIN',
	QUICK_ENTRY = 'QUICK_ENTRY',
	SIDE_PANEL = 'SIDE_PANEL',
	/** The grid and row form of a lines field. */
	LINE_EDITOR = 'LINE_EDITOR',
	/** The fields a workflow transition or a conversion asks for. */
	TRANSITION = 'TRANSITION'
}

/** The device a layout is for. */
export enum FormDevice {
	ANY = 'ANY',
	DESKTOP = 'DESKTOP',
	TABLET = 'TABLET',
	PHONE = 'PHONE'
}

/** What a layout places in a column. */
export enum FormLayoutElementKind {
	FIELD = 'FIELD',
	HEADING = 'HEADING',
	HELP = 'HELP',
	/** Counts of the records of other types linked to the record. */
	RELATED_RECORDS = 'RELATED_RECORDS'
}

/** A field in a layout, with what the layout changes of it. A layout never shows a value its reader may not see. */
export interface IFormLayoutField {
	readonly kind: FormLayoutElementKind.FIELD;
	readonly fieldPath: string;
	readonly labels?: CustomizationText;
	/** Its share of the column in percent, 1 to 100; the whole column when left out. */
	readonly width?: number;
	readonly required?: boolean;
	readonly readOnly?: boolean;
	readonly hidden?: boolean;
	/** Stays in view while the form or the grid scrolls. */
	readonly sticky?: boolean;
}

export interface IFormLayoutText {
	readonly kind: FormLayoutElementKind.HEADING | FormLayoutElementKind.HELP;
	readonly texts: CustomizationText;
}

export interface IFormLayoutRelatedRecords {
	readonly kind: FormLayoutElementKind.RELATED_RECORDS;
	/** The record types counted; every linked type when left out. */
	readonly recordTypes?: readonly string[];
}

export type FormLayoutElement = IFormLayoutField | IFormLayoutText | IFormLayoutRelatedRecords;

export interface IFormLayoutColumn {
	readonly elements: readonly FormLayoutElement[];
}

export interface IFormLayoutSection {
	/** Unique in the layout: what a `SECTION` rule names. */
	readonly key: string;
	readonly labels?: CustomizationText;
	/** One to four. */
	readonly columns: readonly IFormLayoutColumn[];
}

export interface IFormLayoutTab {
	readonly key: string;
	readonly labels?: CustomizationText;
	readonly sections: readonly IFormLayoutSection[];
}

/** The arrangement of a form: tabs of sections of columns of elements. */
export interface IFormLayoutDocument {
	readonly tabs: readonly IFormLayoutTab[];
}

/**
 * A layout of a record type. Of the published layouts of a kind whose audience, device and conditions match, the one
 * with the highest priority is shown.
 */
export interface IFormLayout extends IBasePerTenantAndOrganizationEntityModel {
	recordType: string;
	kind: FormLayoutKind;
	name: string;
	/** The roles it is for; empty for everyone. */
	audienceRoleIds?: ID[] | null;
	device: FormDevice;
	priority: number;
	/** The layout of the same type and kind it inherits from. */
	parentLayoutId?: ID | null;
	/** For `TRANSITION`, the transition it asks its fields for. */
	transitionKey?: string | null;
	draft: IFormLayoutDocument;
	/** Raised by every save of the draft; a save that names an older version is refused as stale. */
	draftVersion: number;
	publishedVersion?: number | null;
	status: CustomizationStatus;
	conditions?: IRule[];
}

/** One published version of a layout. It never changes: a change is published as the next version. */
export interface IFormLayoutVersion extends IBasePerTenantAndOrganizationEntityModel {
	layoutId: ID;
	version: number;
	document: IFormLayoutDocument;
	publishedAt: Date;
	publishedByUserId?: ID | null;
}

/** Where a form action's button is. */
export enum FormActionPlacement {
	TOOLBAR = 'TOOLBAR',
	MENU = 'MENU',
	/** The bulk menu of the type's lists. */
	BULK = 'BULK',
	/** Beside the field its `fieldPath` names. */
	FIELD = 'FIELD'
}

/** What a form action does. */
export enum FormActionKind {
	OPEN_URL = 'OPEN_URL',
	OPEN_PAGE = 'OPEN_PAGE',
	SET_FIELDS = 'SET_FIELDS',
	CREATE_RELATED = 'CREATE_RELATED',
	START_FLOW = 'START_FLOW',
	WORKFLOW_TRANSITION = 'WORKFLOW_TRANSITION',
	CALL_WEBHOOK = 'CALL_WEBHOOK',
	ASK_AGENT = 'ASK_AGENT'
}

/** What each kind of action needs. A `{{path}}` in a text is replaced by the record's value of that field, encoded. */
export interface IFormActionConfigs {
	/** Only `https://` addresses open. */
	readonly [FormActionKind.OPEN_URL]: { readonly url: string };
	/** A path of the web app. */
	readonly [FormActionKind.OPEN_PAGE]: { readonly path: string };
	/** The value of each field, by path. */
	readonly [FormActionKind.SET_FIELDS]: { readonly values: Readonly<Record<string, CustomFieldDefault>> };
	/** The new record's field paths, each with the path of the field it is filled from. */
	readonly [FormActionKind.CREATE_RELATED]: {
		readonly recordType: string;
		readonly mapping: Readonly<Record<string, string>>;
	};
	readonly [FormActionKind.START_FLOW]: { readonly flowId: ID };
	readonly [FormActionKind.WORKFLOW_TRANSITION]: { readonly transitionKey: string };
	readonly [FormActionKind.CALL_WEBHOOK]: { readonly subscriptionId: ID };
	/** The agent is chosen by the platform when none is named. */
	readonly [FormActionKind.ASK_AGENT]: { readonly prompt: string; readonly agentId?: ID };
}

/** What a form action holds whatever its kind. */
export interface IFormActionBase extends IBasePerTenantAndOrganizationEntityModel {
	recordType: string;
	/** Unique within the record type. */
	key: string;
	labels: CustomizationText;
	icon?: string | null;
	placement: FormActionPlacement;
	/** For `FIELD`, the field it is beside. */
	fieldPath?: string | null;
	/** The permission it takes to press it, besides the right to edit the record. */
	permission?: string | null;
	/** What it asks before it runs; empty runs it at once. */
	confirmation?: CustomizationText | null;
	/** The layout of the form it asks for input. */
	inputLayoutId?: ID | null;
	position: number;
	status: CustomizationStatus;
	conditions?: IRule[];
}

/**
 * A button on the records of a type. It acts with the rights of the person who presses it. Its configuration is the one
 * its kind needs, so a check of the kind tells which one it holds.
 */
export type IFormAction<Kind extends FormActionKind = FormActionKind> = IFormActionBase &
	{ [K in Kind]: { kind: K; config: IFormActionConfigs[K] } }[Kind];

/* -------------------------------------------------------------------------------------------------
 * Values
 * ---------------------------------------------------------------------------------------------- */

/** An amount of money: an exact decimal and its ISO 4217 currency code. */
export interface ICustomFieldMoney {
	readonly amount: string;
	readonly currency: string;
}

/** A place: an address, coordinates in decimal degrees, or both. */
export interface ICustomFieldLocation {
	readonly address?: string;
	readonly latitude?: number;
	readonly longitude?: number;
}

/** A drawn signature. */
export interface ICustomFieldSignature {
	/** The drawing, as a `data:image/png` address. */
	readonly image: string;
	readonly signedAt?: string;
}

/** One row of a lines field. */
export interface ICustomFieldLine {
	/** The row's record; absent for a new row. */
	readonly id?: ID;
	readonly values: CustomFieldValues;
}

/**
 * The value of a custom field as the API reads and writes it. An exact number (decimal, percentage) is its decimal
 * text, so no digit is lost; a duration is its seconds; a date is `YYYY-MM-DD` and a date and time is ISO 8601; a
 * choice is its option's key; a person, a team, a file and a record of a field with one target type are its id.
 */
export type CustomFieldValue =
	| string
	| number
	| boolean
	| null
	| ICustomFieldMoney
	| ICustomFieldLocation
	| ICustomFieldSignature
	| IRecordRef
	| readonly string[]
	| readonly IRecordRef[]
	| readonly ICustomFieldLine[];

/** The custom values of a record, by field key. A key left out of a write keeps its value; `null` empties it. */
export interface CustomFieldValues {
	readonly [fieldKey: string]: CustomFieldValue;
}

/** What the reads and writes of a registered record type gain while custom fields are on for the tenant. */
export interface IHasCustomFieldValues {
	customFieldValues?: CustomFieldValues;
}

/** One stored value: a row per record, field and position, with the column of the value's family filled. */
export interface ICustomFieldValueRow extends IBasePerTenantAndOrganizationEntityModel {
	recordType: string;
	recordId: ID;
	fieldId: ID;
	/** The place in a field of several values, from 0. */
	position: number;
	/** Short texts, choice keys, and the first 255 characters of a long text. */
	valueString?: string | null;
	/** Long and formatted texts, locations and signatures. */
	valueText?: string | null;
	/** Numbers, amounts, percentages, ratings and durations in seconds, as an exact decimal. */
	valueNumber?: string | null;
	currency?: string | null;
	/** `YYYY-MM-DD`. */
	valueDate?: string | null;
	valueDateTime?: Date | null;
	valueBoolean?: boolean | null;
	valueRefId?: ID | null;
	valueRefType?: string | null;
	/** Set for a unique field only: what no other live record of its scope may hold. */
	uniqueKey?: string | null;
	/** When a formula or roll-up was computed. */
	computedAt?: Date | null;
}

/** The version of a record's custom values: a write that names an older one is refused as stale. */
export interface ICustomFieldRecordState extends IBasePerTenantAndOrganizationEntityModel {
	recordType: string;
	recordId: ID;
	version: number;
}

/** What changed a value, as the field's history keeps it. */
export enum CustomFieldChangeSource {
	FORM = 'FORM',
	API = 'API',
	IMPORT = 'IMPORT',
	AUTOMATION = 'AUTOMATION',
	WORKFLOW = 'WORKFLOW',
	AGENT = 'AGENT',
	/** A formula, a roll-up or an auto-number. */
	COMPUTED = 'COMPUTED',
	/** An earlier value brought back from the history. */
	RESTORE = 'RESTORE',
	PACKAGE = 'PACKAGE'
}

/** One changed value. */
export interface ICustomFieldValueChange {
	readonly key: string;
	readonly before: CustomFieldValue;
	readonly after: CustomFieldValue;
}

/* -------------------------------------------------------------------------------------------------
 * Record types created without code
 * ---------------------------------------------------------------------------------------------- */

/** What the records of a custom record type are to each other. */
export enum CustomRecordTypeKind {
	LIST = 'LIST',
	/** Lines of a record of the parent type. */
	LINES = 'LINES',
	/** Each record may have a parent of the same type. */
	TREE = 'TREE',
	/** One record per organization, such as settings. */
	SINGLE = 'SINGLE'
}

/** What the records of a custom record type offer. All are on for a new type, workflows excepted. */
export interface ICustomRecordTypeCapabilities {
	readonly comments: boolean;
	readonly attachments: boolean;
	readonly followers: boolean;
	readonly timeline: boolean;
	readonly history: boolean;
	readonly workflows: boolean;
	readonly import: boolean;
	readonly export: boolean;
	readonly print: boolean;
	readonly search: boolean;
	readonly events: boolean;
}

/** Where a custom record type is in the menu. */
export interface ICustomRecordTypeMenu {
	readonly visible: boolean;
	/** The menu group it is under; the top level when left out. */
	readonly groupKey?: string;
	readonly position?: number;
}

/** A record type an administrator created. The registry lists it under `custom:<key>`. */
export interface ICustomRecordType extends IBasePerTenantAndOrganizationEntityModel {
	/** Unique in the tenant; at most `CUSTOM_FIELD_LIMITS.recordTypeKeyLength` characters. */
	key: string;
	/** The names of one record and of several, by language code. */
	labels: Readonly<Record<string, IRecordTypeLabels>>;
	icon?: string | null;
	description?: string | null;
	kind: CustomRecordTypeKind;
	/** For `LINES`, the record type whose records hold the lines. */
	parentTypeKey?: string | null;
	scope: RecordTypeScopeEnum;
	/** The organizations that use it; empty for every organization of the tenant. */
	organizationIds?: ID[] | null;
	/** The field that titles a record, unless a formula does. */
	titleFieldKey?: string | null;
	titleFormula?: string | null;
	/** The numbering series of its records. */
	seriesKey?: string | null;
	capabilities: ICustomRecordTypeCapabilities;
	menu?: ICustomRecordTypeMenu | null;
	/** The person field whose value owns a record; the person who created it when left out. */
	ownerFieldKey?: string | null;
	status: CustomizationStatus;
}

/** Which records of a custom record type a role reaches. */
export enum CustomRecordAccessScope {
	OWN = 'OWN',
	TEAM = 'TEAM',
	ORGANIZATION = 'ORGANIZATION',
	ALL = 'ALL'
}

/** What a role may do with the records of a custom record type. Super admins and admins hold everything. */
export interface ICustomRecordTypeAccess extends IBasePerTenantAndOrganizationEntityModel {
	recordTypeId: ID;
	roleId: ID;
	canView: boolean;
	canCreate: boolean;
	canEdit: boolean;
	canDelete: boolean;
	canExport: boolean;
	canImport: boolean;
	scope: CustomRecordAccessScope;
}

/** A record of a custom record type; its fields are its custom values. */
export interface ICustomRecord extends IBasePerTenantAndOrganizationEntityModel, IHasCustomFieldValues {
	recordTypeId: ID;
	/** Unique in the organization for its type. */
	number?: string | null;
	title?: string | null;
	ownerUserId?: ID | null;
	/** For `TREE`, the record above it. */
	parentRecordId?: ID | null;
	/** For `LINES`, the record that holds it. */
	lineOfRecordType?: string | null;
	lineOfRecordId?: ID | null;
	position?: number | null;
	/** For `TREE`, the ids from the root to the record, joined by `/`. */
	path?: string | null;
	version: number;
}

/* -------------------------------------------------------------------------------------------------
 * Templates and packages
 * ---------------------------------------------------------------------------------------------- */

/** Who starts records from a template. */
export enum RecordTemplateVisibility {
	PRIVATE = 'PRIVATE',
	SHARED = 'SHARED'
}

/** Saved values to start records from. */
export interface IRecordTemplate extends IBasePerTenantAndOrganizationEntityModel {
	recordType: string;
	name: string;
	/** The values by field path: `cf.<key>` for a custom field. */
	values: Readonly<Record<string, unknown>>;
	visibility: RecordTemplateVisibility;
	ownerUserId: ID;
	isDisabled: boolean;
}

/** What an item of a customization package is. */
export enum CustomizationItemKind {
	RECORD_TYPE = 'RECORD_TYPE',
	FIELD = 'FIELD',
	OVERRIDE = 'OVERRIDE',
	RULE = 'RULE',
	LAYOUT = 'LAYOUT',
	ACTION = 'ACTION'
}

/** One item of a package. */
export interface ICustomizationItemRef {
	readonly kind: CustomizationItemKind;
	readonly recordType: string;
	readonly key: string;
}

/** How an item of a package compares with what the tenant has. */
export enum CustomizationItemDifference {
	NEW = 'NEW',
	CHANGED = 'CHANGED',
	/** The tenant has another item of that key. */
	CONFLICT = 'CONFLICT',
	UNCHANGED = 'UNCHANGED'
}

export interface ICustomizationPackageDiffItem extends ICustomizationItemRef {
	readonly difference: CustomizationItemDifference;
}

/** What the importer decided about a conflict. */
export enum CustomizationConflictChoice {
	SKIP = 'SKIP',
	RENAME = 'RENAME',
	REPLACE = 'REPLACE'
}

export interface ICustomizationPackageChoice extends ICustomizationItemRef {
	readonly choice: CustomizationConflictChoice;
	/** For `RENAME`. */
	readonly newKey?: string;
}

export enum CustomizationPackageImportState {
	PREVIEWED = 'PREVIEWED',
	APPLIED = 'APPLIED',
	UNDONE = 'UNDONE',
	FAILED = 'FAILED'
}

/** One import of a customization package. It can be undone while nothing it created holds values. */
export interface ICustomizationPackageImport extends IBasePerTenantAndOrganizationEntityModel {
	packageName: string;
	/** The SHA-256 of the package file. */
	packageHash: string;
	diff: readonly ICustomizationPackageDiffItem[];
	choices?: readonly ICustomizationPackageChoice[] | null;
	createdItems?: ReadonlyArray<ICustomizationItemRef & { readonly id: ID }> | null;
	state: CustomizationPackageImportState;
	appliedAt?: Date | null;
	undoneAt?: Date | null;
}

/* -------------------------------------------------------------------------------------------------
 * Refusals
 * ---------------------------------------------------------------------------------------------- */

/** Why a customization or a value was refused. */
export enum CustomFieldErrorCode {
	/** A visible required field without a value. */
	CUSTOM_FIELD_REQUIRED = 'CUSTOM_FIELD_REQUIRED',
	/** A value that is not of its field's type, is outside its limits or breaks a rule. */
	CUSTOM_FIELD_INVALID = 'CUSTOM_FIELD_INVALID',
	/** A value of a unique field that another live record holds. */
	CUSTOM_FIELD_DUPLICATE = 'CUSTOM_FIELD_DUPLICATE',
	/** A write to a field its writer may not see or change. */
	CUSTOM_FIELD_MASKED = 'CUSTOM_FIELD_MASKED',
	/** A write that names an older version than the stored one. */
	CUSTOM_FIELD_STALE = 'CUSTOM_FIELD_STALE',
	/** Formulas or rules that depend on each other. */
	CUSTOM_FIELD_CYCLE = 'CUSTOM_FIELD_CYCLE',
	/** One item more than {@link CUSTOM_FIELD_LIMITS} allows. */
	CUSTOM_FIELD_LIMIT = 'CUSTOM_FIELD_LIMIT',
	/** A change that a field with values, or one that is used elsewhere, does not allow. */
	CUSTOM_FIELD_IN_USE = 'CUSTOM_FIELD_IN_USE',
	/** A layout that hides or leaves out a required field. */
	LAYOUT_HIDES_REQUIRED = 'LAYOUT_HIDES_REQUIRED',
	/** The deletion of a custom record type that has records. */
	RECORD_TYPE_HAS_RECORDS = 'RECORD_TYPE_HAS_RECORDS'
}

/** One reason a customization or a value was refused. */
export interface ICustomFieldFault {
	readonly code: CustomFieldErrorCode;
	/** A plain English sentence, for logs and for a caller with no translation of its own. */
	readonly message: string;
	/** The field, section or item it is about; for a cycle, every path of the cycle in order. */
	readonly paths: readonly string[];
	/** For a duplicate, the record that holds the value; only when the writer may view it. */
	readonly heldBy?: IRecordRef;
	/** For a limit, how many are allowed. */
	readonly limit?: number;
}

/* -------------------------------------------------------------------------------------------------
 * Ports
 *
 * Other plugins inject them with `@Optional()`: they are bound only where the custom fields plugin is loaded, and
 * without them a feature works as it does for records that have no custom fields. The source of the record types a
 * tenant creates is `IRecordTypeSource`, which the plugin binds into the core registry.
 * ---------------------------------------------------------------------------------------------- */

/** Who a form is resolved for. */
export interface ICustomFieldAudience {
	readonly tenantId: ID;
	readonly organizationId?: ID;
	readonly roleIds: readonly ID[];
	/** `ANY` when left out. */
	readonly device?: FormDevice;
}

/** The published customization of a record type, resolved for an audience. */
export interface ICustomFieldMetadata {
	readonly recordType: IRecordType;
	readonly fields: readonly ICustomFieldDefinition[];
	readonly overrides: readonly ICustomFieldOverride[];
	readonly rules: readonly ICustomFieldRule[];
	/** At most one of each kind, its inheritance applied, a transition form per transition. */
	readonly layouts: ReadonlyArray<
		Pick<IFormLayout, 'id' | 'kind' | 'transitionKey'> & { document: IFormLayoutDocument }
	>;
	readonly actions: readonly IFormAction[];
}

/** The injection token of the resolved customization of a record type. */
export const CUSTOM_FIELD_METADATA = 'CUSTOM_FIELD_METADATA';

export interface ICustomFieldMetadataReader {
	/** @returns The customization, or null when the record type is not registered or the tenant has the feature off. */
	resolve(recordType: string, audience: ICustomFieldAudience): Promise<ICustomFieldMetadata | null>;
}

export interface ICustomFieldReadOptions {
	/** The keys of the fields read; every published field when left out. */
	readonly fields?: readonly string[];
	/** Who reads: a value this person may not see is left out. */
	readonly viewer: IViewer;
}

/** The injection token of the reader of custom values. */
export const CUSTOM_FIELD_VALUE_READER = 'CUSTOM_FIELD_VALUE_READER';

export interface ICustomFieldValueReader {
	/** @returns The values of each record by its id; a record without values has an empty entry. */
	readMany(
		recordType: string,
		recordIds: readonly ID[],
		options: ICustomFieldReadOptions
	): Promise<Readonly<Record<ID, CustomFieldValues>>>;
}

/** Who writes values: a person or an agent with their rights, or the system in a tenant. */
export type CustomFieldWriter =
	| { readonly type: ActorTypeEnum.User | ActorTypeEnum.Agent; readonly viewer: IViewer }
	| { readonly type: ActorTypeEnum.System; readonly tenantId: ID; readonly organizationId?: ID };

export interface ICustomFieldWriteOptions<TManager = unknown> {
	/** The entity manager of the caller's transaction: the values commit with the record or not at all. */
	readonly manager: TManager;
	readonly actor: CustomFieldWriter;
	readonly source: CustomFieldChangeSource;
	/** Validates only: a preview or a dry run. */
	readonly checkOnly?: boolean;
}

/** What a write decided. A write with faults stores nothing. */
export interface ICustomFieldWriteResult {
	readonly faults: readonly ICustomFieldFault[];
	readonly changes: readonly ICustomFieldValueChange[];
}

/** The injection token of the writer of custom values. */
export const CUSTOM_FIELD_VALUE_WRITER = 'CUSTOM_FIELD_VALUE_WRITER';

export interface ICustomFieldValueWriter<TManager = unknown> {
	/** Holds the values to the verdict a form of the record would give, then stores them. */
	validateAndWrite(
		recordType: string,
		recordId: ID,
		values: CustomFieldValues,
		options: ICustomFieldWriteOptions<TManager>
	): Promise<ICustomFieldWriteResult>;
}
