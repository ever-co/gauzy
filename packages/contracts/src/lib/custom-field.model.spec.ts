import { UserTypeEnum, type IViewer } from './advanced-access.model';
import { ActorTypeEnum } from './base-entity.model';
import {
	COMPUTED_CUSTOM_FIELD_TYPES,
	CustomFieldChangeSource,
	CustomFieldCopyMode,
	CustomFieldCurrencyMode,
	CustomFieldErrorCode,
	CustomFieldRollUpAggregate,
	CustomFieldRuleKind,
	CustomFieldType,
	CustomFieldUniqueScope,
	CustomFieldValue,
	CustomFieldValues,
	CustomizationConflictChoice,
	CustomizationItemDifference,
	CustomizationItemKind,
	CustomizationPackageImportState,
	CustomizationSource,
	CustomizationStatus,
	CustomRecordAccessScope,
	CustomRecordTypeKind,
	CUSTOM_FIELD_LIMITS,
	CUSTOM_FIELD_METADATA,
	CUSTOM_FIELD_PATH_PREFIX,
	CUSTOM_FIELD_PERMISSIONS,
	CUSTOM_FIELD_VALUE_READER,
	CUSTOM_FIELD_VALUE_WRITER,
	CUSTOM_RECORD_TYPE_KEY_PREFIX,
	FormActionKind,
	FormActionPlacement,
	FormDevice,
	FormLayoutElementKind,
	FormLayoutKind,
	ICustomFieldDefinition,
	ICustomFieldMetadataReader,
	ICustomFieldRule,
	ICustomFieldValueReader,
	ICustomFieldValueWriter,
	ICustomizationPackageImport,
	ICustomRecordType,
	IFormAction,
	IFormActionConfigs,
	IFormLayout,
	IRecordTemplate,
	RecordTemplateVisibility
} from './custom-field.model';
import { QuestionType } from './question-set.model';
import { IRecordType, RecordTypeOriginEnum, RecordTypeScopeEnum } from './record-type.model';

const ACME = '3a6c9e20-0000-4000-8000-000000000001';
const ACME_EU = '3a6c9e20-0000-4000-8000-000000000002';
const MARIE = '3a6c9e20-0000-4000-8000-000000000003';
const SCOPE = { tenantId: ACME, organizationId: ACME_EU };

const MARIE_VIEWER: IViewer = {
	tenantId: ACME,
	userId: MARIE,
	organizationId: ACME_EU,
	organizationIds: [ACME_EU],
	permissions: ['ORG_CONTACT_VIEW'],
	userType: UserTypeEnum.INTERNAL
};

/** The width of every column that stores the key of a record type. */
const RECORD_TYPE_COLUMN_WIDTH = 64;

/** The columns with a width of their own and the values they hold. */
const STORED_VALUES: Array<{ column: string; width: number; values: string[] }> = [
	{ column: 'custom_field_definition.type', width: 24, values: Object.values(CustomFieldType) },
	{ column: 'custom_field_definition.viewPermission', width: 64, values: Object.values(CUSTOM_FIELD_PERMISSIONS) }
];

/** The values of the other enumerated columns, each as the data model lists them. */
const PLAN_VALUES: Array<[string, Record<string, string>, string[]]> = [
	['status', CustomizationStatus, ['DRAFT', 'PUBLISHED', 'DEPRECATED', 'ARCHIVED']],
	['custom_field_definition.source', CustomizationSource, ['USER', 'PLUGIN', 'CODE', 'PACKAGE']],
	[
		'custom_field_rule.kind',
		CustomFieldRuleKind,
		[
			'VISIBLE',
			'REQUIRED',
			'READ_ONLY',
			'OPTIONS',
			'REFERENCE_FILTER',
			'COPY_FROM',
			'DEFAULT',
			'VALIDATE',
			'SECTION'
		]
	],
	['form_layout.kind', FormLayoutKind, ['MAIN', 'QUICK_ENTRY', 'SIDE_PANEL', 'LINE_EDITOR', 'TRANSITION']],
	['form_layout.device', FormDevice, ['ANY', 'DESKTOP', 'TABLET', 'PHONE']],
	['form_action.placement', FormActionPlacement, ['TOOLBAR', 'MENU', 'BULK', 'FIELD']],
	[
		'form_action.kind',
		FormActionKind,
		[
			'OPEN_URL',
			'OPEN_PAGE',
			'SET_FIELDS',
			'CREATE_RELATED',
			'START_FLOW',
			'WORKFLOW_TRANSITION',
			'CALL_WEBHOOK',
			'ASK_AGENT'
		]
	],
	['custom_record_type.kind', CustomRecordTypeKind, ['LIST', 'LINES', 'TREE', 'SINGLE']],
	['custom_record_type_access.scope', CustomRecordAccessScope, ['OWN', 'TEAM', 'ORGANIZATION', 'ALL']],
	['record_template.visibility', RecordTemplateVisibility, ['PRIVATE', 'SHARED']],
	[
		'customization_package_import.state',
		CustomizationPackageImportState,
		['PREVIEWED', 'APPLIED', 'UNDONE', 'FAILED']
	]
];

const contactType: IRecordType = {
	key: 'OrganizationContact',
	origin: RecordTypeOriginEnum.CORE,
	labels: { singular: 'Contact', plural: 'Contacts' },
	scope: RecordTypeScopeEnum.ORGANIZATION,
	permissions: { view: ['ORG_CONTACT_VIEW'], edit: ['ORG_CONTACT_EDIT'] }
};

const contractValue: ICustomFieldDefinition = {
	...SCOPE,
	id: 'field-contract-value',
	recordType: 'OrganizationContact',
	key: 'contract_value',
	labels: { en: 'Contract value' },
	type: CustomFieldType.MONEY,
	config: { currencyMode: CustomFieldCurrencyMode.PER_VALUE, precision: 2 },
	behavior: { required: true, list: true, filter: true, history: true },
	position: 1,
	viewPermission: null,
	editPermission: 'ORG_CONTACT_EDIT',
	status: CustomizationStatus.PUBLISHED,
	source: CustomizationSource.USER,
	version: 3
};

describe('custom field contracts', () => {
	it('fits every stored value in the width of its column', () => {
		const tooWide = STORED_VALUES.flatMap(({ column, width, values }) =>
			values.filter((value) => value.length > width).map((value) => `${column}: ${value}`)
		);

		expect(tooWide).toEqual([]);
	});

	it.each(PLAN_VALUES)(
		'names the values of %s as the data model does, each by its own name',
		(_column, values, plan) => {
			expect(Object.values(values)).toEqual(plan);
			expect(Object.keys(values)).toEqual(plan);
		}
	);

	it('holds every type a question is answered in, and the types only a record needs', () => {
		const types: string[] = Object.values(CustomFieldType);

		expect(types).toEqual(expect.arrayContaining(Object.values(QuestionType)));
		expect(types).toHaveLength(33);
		expect(new Set(types).size).toBe(types.length);
		expect(Object.keys(CustomFieldType)).toEqual(types);
		expect(COMPUTED_CUSTOM_FIELD_TYPES).toEqual(['FORMULA', 'ROLL_UP', 'AUTO_NUMBER']);
	});

	it('names the eight permissions, each by its own value', () => {
		expect(Object.values(CUSTOM_FIELD_PERMISSIONS)).toEqual([
			'CUSTOM_FIELDS_MANAGE',
			'FORM_LAYOUTS_MANAGE',
			'FORM_ACTIONS_MANAGE',
			'CUSTOM_RECORD_TYPES_MANAGE',
			'CUSTOMIZATION_PACKAGES_MANAGE',
			'CUSTOM_FIELD_HISTORY_VIEW',
			'RECORD_TEMPLATES_SHARE',
			'CUSTOM_FIELD_SCRIPTS_MANAGE'
		]);
		expect(Object.keys(CUSTOM_FIELD_PERMISSIONS)).toEqual(Object.values(CUSTOM_FIELD_PERMISSIONS));
	});

	it('names the refusals the API answers with', () => {
		expect(Object.values(CustomFieldErrorCode)).toEqual([
			'CUSTOM_FIELD_REQUIRED',
			'CUSTOM_FIELD_INVALID',
			'CUSTOM_FIELD_DUPLICATE',
			'CUSTOM_FIELD_MASKED',
			'CUSTOM_FIELD_STALE',
			'CUSTOM_FIELD_CYCLE',
			'CUSTOM_FIELD_LIMIT',
			'CUSTOM_FIELD_IN_USE',
			'LAYOUT_HIDES_REQUIRED',
			'RECORD_TYPE_HAS_RECORDS'
		]);
	});

	it('states the caps and the prefixes other code builds names with', () => {
		expect(CUSTOM_FIELD_LIMITS).toEqual({
			keyLength: 64,
			recordTypeKeyLength: 57,
			fieldsPerRecordType: 300,
			optionsPerField: 2000,
			valuesPerField: 500,
			rulesPerRecordType: 100,
			layoutsPerRecordType: 50,
			columnsPerSection: 4,
			actionsPerRecordType: 30,
			customRecordTypesPerTenant: 200,
			precision: 9
		});
		expect(`${CUSTOM_FIELD_PATH_PREFIX}${contractValue.key}`).toBe('cf.contract_value');
		expect(`${CUSTOM_RECORD_TYPE_KEY_PREFIX}vehicle`).toBe('custom:vehicle');
	});

	it('keeps the longest key of a custom record type inside a `recordType` column, prefix included', () => {
		const longest = `${CUSTOM_RECORD_TYPE_KEY_PREFIX}${'v'.repeat(CUSTOM_FIELD_LIMITS.recordTypeKeyLength)}`;

		expect(longest).toHaveLength(RECORD_TYPE_COLUMN_WIDTH);
	});

	it('types a value of every shape, an exact number as its decimal text', () => {
		const values: CustomFieldValues = {
			nickname: 'Acme',
			discount: '12.5',
			tracked_seconds: 5400,
			vip: true,
			contract_value: { amount: '1200.00', currency: 'EUR' },
			site: { address: '1 Harbor Street', latitude: 52.5, longitude: 13.4 },
			tags: ['north', 'priority'],
			account_manager: MARIE,
			subject: { recordType: 'Task', recordId: 'task-1' },
			lines: [{ values: { quantity: 2 } }],
			notes: null
		};
		// @ts-expect-error an amount without its currency is no amount
		const amountAlone: CustomFieldValue = { amount: '1200.00' };

		expect(Object.keys(values)).toHaveLength(11);
		expect(amountAlone).toEqual({ amount: '1200.00' });
	});

	it('ties the configuration of an action to its kind', () => {
		const action = <Kind extends FormActionKind>(
			kind: Kind,
			config: IFormActionConfigs[Kind]
		): IFormAction<Kind> => ({
			...SCOPE,
			recordType: 'OrganizationContact',
			key: kind.toLowerCase(),
			labels: { en: kind },
			placement: FormActionPlacement.TOOLBAR,
			kind,
			config,
			position: 0,
			status: CustomizationStatus.DRAFT
		});

		const open = action(FormActionKind.OPEN_URL, { url: 'https://maps.example.com/?q={{cf.site}}' });
		const fill = action(FormActionKind.SET_FIELDS, { values: { 'cf.reviewed_on': { formula: 'today()' } } });
		// @ts-expect-error an address is no flow
		const mistaken = action(FormActionKind.START_FLOW, { url: 'https://example.com' });

		expect(open.config.url).toContain('{{cf.site}}');
		expect(Object.keys(fill.config.values)).toEqual(['cf.reviewed_on']);
		expect(mistaken.kind).toBe('START_FLOW');
	});

	it('ties them for an action of any kind too, and a check of the kind tells the configuration', () => {
		const flowOf = (action: IFormAction): string | null =>
			action.kind === FormActionKind.START_FLOW ? action.config.flowId : null;
		const start: IFormAction = {
			...SCOPE,
			recordType: 'OrganizationContact',
			key: 'welcome',
			labels: { en: 'Send the welcome pack' },
			placement: FormActionPlacement.TOOLBAR,
			kind: FormActionKind.START_FLOW,
			config: { flowId: 'flow-1' },
			position: 0,
			status: CustomizationStatus.DRAFT
		};
		const { config, ...rest } = start;
		// @ts-expect-error the configuration of a flow opens no address
		const mistaken: IFormAction = { ...rest, kind: FormActionKind.OPEN_URL, config: { flowId: 'flow-1' } };

		expect(config).toEqual({ flowId: 'flow-1' });
		expect(flowOf(start)).toBe('flow-1');
		expect(flowOf(mistaken)).toBeNull();
	});

	it('types a rule, a layout, a record type, a template and an import with the columns they are stored in', () => {
		const rule: ICustomFieldRule = {
			...SCOPE,
			recordType: 'OrganizationContact',
			kind: CustomFieldRuleKind.COPY_FROM,
			target: 'cf.region',
			config: {
				copy: { referencePath: 'cf.partner', fieldPath: 'cf.region', mode: CustomFieldCopyMode.WHEN_EMPTY }
			},
			position: 0,
			status: CustomizationStatus.PUBLISHED,
			dependsOn: ['cf.partner']
		};
		const layout: IFormLayout = {
			...SCOPE,
			recordType: 'OrganizationContact',
			kind: FormLayoutKind.MAIN,
			name: 'Sales',
			device: FormDevice.ANY,
			priority: 10,
			draft: {
				tabs: [
					{
						key: 'details',
						sections: [
							{
								key: 'terms',
								columns: [
									{
										elements: [
											{ kind: FormLayoutElementKind.HEADING, texts: { en: 'Terms' } },
											{
												kind: FormLayoutElementKind.FIELD,
												fieldPath: 'cf.contract_value',
												width: 50
											},
											{ kind: FormLayoutElementKind.RELATED_RECORDS, recordTypes: ['Invoice'] }
										]
									}
								]
							}
						]
					}
				]
			},
			draftVersion: 1,
			status: CustomizationStatus.DRAFT
		};
		const vehicle: ICustomRecordType = {
			tenantId: ACME,
			key: 'vehicle',
			labels: { en: { singular: 'Vehicle', plural: 'Vehicles' } },
			kind: CustomRecordTypeKind.LIST,
			scope: RecordTypeScopeEnum.TENANT,
			capabilities: {
				comments: true,
				attachments: true,
				followers: true,
				timeline: true,
				history: true,
				workflows: false,
				import: true,
				export: true,
				print: true,
				search: true,
				events: true
			},
			status: CustomizationStatus.PUBLISHED
		};
		const template: IRecordTemplate = {
			...SCOPE,
			recordType: 'OrganizationContact',
			name: 'New partner',
			values: { 'cf.contract_value': { amount: '0', currency: 'EUR' } },
			visibility: RecordTemplateVisibility.SHARED,
			ownerUserId: MARIE,
			isDisabled: false
		};
		const field = { kind: CustomizationItemKind.FIELD, recordType: 'OrganizationContact', key: 'contract_value' };
		const packageImport: ICustomizationPackageImport = {
			tenantId: ACME,
			packageName: 'Sales basics',
			packageHash: 'a'.repeat(64),
			diff: [{ ...field, difference: CustomizationItemDifference.CONFLICT }],
			choices: [{ ...field, choice: CustomizationConflictChoice.RENAME, newKey: 'contract_value_2' }],
			state: CustomizationPackageImportState.PREVIEWED
		};
		const secondColumnOfText: IFormLayout = {
			...layout,
			// @ts-expect-error a layout is tabs of sections: a column alone is none
			draft: { columns: [] }
		};

		expect(rule.config?.copy?.mode).toBe('WHEN_EMPTY');
		expect(layout.draft.tabs[0].sections[0].columns[0].elements).toHaveLength(3);
		expect(vehicle.capabilities.workflows).toBe(false);
		expect(template.values['cf.contract_value']).toEqual({ amount: '0', currency: 'EUR' });
		expect(packageImport.choices?.[0].newKey).toBe('contract_value_2');
		expect(secondColumnOfText.name).toBe('Sales');
	});

	it('types a roll-up of related records and one of tracked time', () => {
		const spent: ICustomFieldDefinition = {
			...contractValue,
			key: 'spent',
			type: CustomFieldType.ROLL_UP,
			config: {
				rollUp: {
					source: 'RELATED_RECORDS',
					relation: 'invoices',
					aggregate: CustomFieldRollUpAggregate.SUM,
					fieldPath: 'totalValue',
					filter: { status: { eq: 'PAID' } }
				}
			},
			behavior: { unique: true, uniqueScope: CustomFieldUniqueScope.TENANT }
		};
		const mistaken: ICustomFieldDefinition = {
			...spent,
			config: {
				// @ts-expect-error tracked time is measured over a period
				rollUp: { source: 'TRACKED_TIME', measure: 'HOURS' }
			}
		};

		expect(spent.config.rollUp?.source).toBe('RELATED_RECORDS');
		expect(mistaken.key).toBe('spent');
	});

	it('types the three ports a feature reads the fields and reads and writes the values through', async () => {
		const stored: Record<string, CustomFieldValues> = {
			'contact-1': { contract_value: { amount: '10.00', currency: 'EUR' } }
		};
		const metadata: ICustomFieldMetadataReader = {
			resolve: async (recordType) =>
				recordType === contactType.key
					? {
							recordType: contactType,
							fields: [contractValue],
							overrides: [],
							rules: [],
							layouts: [],
							actions: []
						}
					: null
		};
		const reader: ICustomFieldValueReader = {
			readMany: async (_recordType, recordIds) =>
				Object.fromEntries(recordIds.map((id) => [id, stored[id] ?? {}]))
		};
		const written: string[] = [];
		const writer: ICustomFieldValueWriter<{ transaction: string }> = {
			validateAndWrite: async (_recordType, recordId, values, { manager, actor, source, checkOnly }) => {
				if (values['contract_value'] === null) {
					return {
						faults: [
							{
								code: CustomFieldErrorCode.CUSTOM_FIELD_REQUIRED,
								message: 'Contract value is required',
								paths: ['cf.contract_value']
							}
						],
						changes: []
					};
				}
				if (!checkOnly) {
					written.push(`${manager.transaction}:${recordId}:${actor.type}:${source}`);
				}
				return { faults: [], changes: [{ key: 'contract_value', before: null, after: 'x' }] };
			}
		};
		const options = {
			manager: { transaction: 'tx-1' },
			actor: { type: ActorTypeEnum.User, viewer: MARIE_VIEWER },
			source: CustomFieldChangeSource.API
		} as const;
		const value = { contract_value: { amount: '20.00', currency: 'EUR' } };

		const fields = await metadata.resolve('OrganizationContact', {
			...SCOPE,
			roleIds: [],
			device: FormDevice.PHONE
		});
		const values = await reader.readMany('OrganizationContact', ['contact-1', 'contact-2'], {
			viewer: MARIE_VIEWER
		});
		const refused = await writer.validateAndWrite(
			'OrganizationContact',
			'contact-1',
			{ contract_value: null },
			options
		);
		await writer.validateAndWrite('OrganizationContact', 'contact-1', value, { ...options, checkOnly: true });
		await writer.validateAndWrite('OrganizationContact', 'contact-1', value, options);

		expect([CUSTOM_FIELD_METADATA, CUSTOM_FIELD_VALUE_READER, CUSTOM_FIELD_VALUE_WRITER]).toEqual([
			'CUSTOM_FIELD_METADATA',
			'CUSTOM_FIELD_VALUE_READER',
			'CUSTOM_FIELD_VALUE_WRITER'
		]);
		expect(fields?.fields.map(({ key }) => key)).toEqual(['contract_value']);
		expect(await metadata.resolve('Unknown', { tenantId: ACME, roleIds: [] })).toBeNull();
		expect(values).toEqual({ ...stored, 'contact-2': {} });
		expect(refused.faults[0].code).toBe('CUSTOM_FIELD_REQUIRED');
		expect(written).toEqual([`tx-1:contact-1:${ActorTypeEnum.User}:API`]);
	});
});
