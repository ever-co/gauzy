import { ActorTypeEnum } from './base-entity.model';
import {
	AnonymizationReplacement,
	ConsolidationMethod,
	CounterpartMode,
	DataHandlerCategory,
	DataRunKind,
	DemoDataSize,
	IOrganizationDataHandler,
	IOrganizationDataRun,
	IOrganizationDefaultDeclaration,
	IOrganizationDefaultValue,
	IOrganizationProfile,
	IOrganizationProfileDetails,
	IOrganizationRelationship,
	IOrganizationSetupRun,
	IOrganizationSetupStepContribution,
	IOrganizationShare,
	IOrganizationShareableType,
	IOrganizationSharingReader,
	IOrganizationStructureEventPayloads,
	IOrganizationTree,
	IOrganizationTreeReader,
	IShareClass,
	IShareHoldingsReport,
	IShareTransaction,
	InterOrganizationPricePolicy,
	ORGANIZATION_DATA_RUN_AGGREGATE_TYPE,
	ORGANIZATION_DATA_RUN_OPERATION_TYPES,
	ORGANIZATION_STRUCTURE_EVENT_NAMES,
	ORGANIZATION_STRUCTURE_LIMITS,
	OrganizationDefaultArea,
	OrganizationDefaultScope,
	OrganizationDefaultSource,
	OrganizationDefaultValueType,
	OrganizationKind,
	OrganizationLockReason,
	OrganizationSetupRunState,
	OrganizationSetupStepStatus,
	OrganizationStructureErrorCode,
	OrganizationStructureEventName,
	ShareMemberOrigin,
	ShareMode,
	ShareTransactionKind,
	ShareTransactionState,
	ShareholderKind,
	SharingDefaultMode
} from './organization-structure.model';

const TENANT_ID = '7c1d2e30-0000-4000-8000-000000000001';
const ACME_GROUP = '7c1d2e30-0000-4000-8000-000000000002';
const ACME_UK = '7c1d2e30-0000-4000-8000-000000000003';
const ACME_DE = '7c1d2e30-0000-4000-8000-000000000004';
const MARIE = '7c1d2e30-0000-4000-8000-000000000005';
const SCOPE = { tenantId: TENANT_ID, organizationId: ACME_UK };

/** One payload per event: a name without a payload, or a payload of the wrong shape, does not compile. */
const SAMPLE_EVENTS: { [Name in OrganizationStructureEventName]: IOrganizationStructureEventPayloads[Name] } = {
	'organization_structure.tree.changed': {
		organizationId: ACME_UK,
		parentBefore: null,
		parentAfter: ACME_GROUP,
		ownership: { ownershipPercent: '80', ownedFrom: '2025-01-01', consolidationMethod: ConsolidationMethod.FULL }
	},
	'organization_structure.profile.changed': {
		organizationId: ACME_UK,
		before: { shortCode: 'AUK' },
		after: { shortCode: 'AUK1' }
	},
	'organization_structure.country.changed': { organizationId: ACME_DE, before: null, after: 'DE' },
	'organization_structure.default.changed': {
		key: 'selling.settlementTerm',
		organizationId: ACME_GROUP,
		scope: OrganizationDefaultScope.GROUP,
		enforced: true
	},
	'organization_structure.share.changed': {
		recordType: 'organization_contact',
		recordId: '7c1d2e30-0000-4000-8000-000000000010',
		added: [ACME_DE],
		removed: []
	},
	'organization_structure.relationship.changed': {
		relationshipId: '7c1d2e30-0000-4000-8000-000000000011',
		organizationId: ACME_UK,
		counterpartOrganizationId: ACME_DE,
		isActive: true
	},
	'organization_structure.setup.step_applied': {
		runId: '7c1d2e30-0000-4000-8000-000000000012',
		step: 'profile',
		actorKind: ActorTypeEnum.Agent
	},
	'organization_structure.sandbox.expiring': {
		organizationId: '7c1d2e30-0000-4000-8000-000000000013',
		sourceOrganizationId: ACME_UK,
		expiresAt: '2026-12-29T00:00:00.000Z'
	},
	'organization_structure.sandbox.expired': {
		organizationId: '7c1d2e30-0000-4000-8000-000000000013',
		sourceOrganizationId: ACME_UK,
		expiresAt: '2026-12-29T00:00:00.000Z'
	},
	'share_register.holding.changed': { shareClassId: '7c1d2e30-0000-4000-8000-000000000014', holders: [MARIE] }
};

/** The stored columns of the plan and the enums whose values they hold. */
const STORED_ENUMS: Array<{ column: string; width: number; values: string[] }> = [
	{ column: 'organization_profile.consolidationMethod', width: 12, values: Object.values(ConsolidationMethod) },
	{ column: 'organization_profile.kind', width: 8, values: Object.values(OrganizationKind) },
	{ column: 'organization_profile.lockedBy', width: 24, values: Object.values(OrganizationLockReason) },
	{ column: 'organization_share.mode', width: 8, values: Object.values(ShareMode) },
	{ column: 'organization_share_member.origin', width: 6, values: Object.values(ShareMemberOrigin) },
	{ column: 'organization_share_default.mode', width: 8, values: Object.values(SharingDefaultMode) },
	{ column: 'organization_relationship.counterpartMode', width: 8, values: Object.values(CounterpartMode) },
	{ column: 'organization_relationship.pricePolicy', width: 12, values: Object.values(InterOrganizationPricePolicy) },
	{ column: 'organization_setup_run.state', width: 10, values: Object.values(OrganizationSetupRunState) },
	{ column: 'organization_data_run.kind', width: 16, values: Object.values(DataRunKind) },
	{ column: 'shareholder.holderKind', width: 12, values: Object.values(ShareholderKind) },
	{ column: 'share_transaction.kind', width: 10, values: Object.values(ShareTransactionKind) },
	{ column: 'share_transaction.state', width: 10, values: Object.values(ShareTransactionState) }
];

describe('organization structure contracts', () => {
	it('fits every stored enum value in the width of its column', () => {
		const tooWide = STORED_ENUMS.flatMap(({ column, width, values }) =>
			values.filter((value) => value.length > width).map((value) => `${column}: ${value}`)
		);

		expect(tooWide).toEqual([]);
	});

	it('gives every event one payload, named organization_structure.* or share_register.*', () => {
		const names = Object.values(ORGANIZATION_STRUCTURE_EVENT_NAMES);

		expect(Object.keys(SAMPLE_EVENTS).sort()).toEqual([...names].sort());
		for (const name of names) {
			expect(name).toMatch(/^(organization_structure|share_register)\.[a-z_]+\.[a-z_]+$/);
		}
	});

	it('runs each data run kind as its own core operation type, on the organization aggregate', () => {
		const kinds = Object.values(DataRunKind);

		expect(Object.keys(ORGANIZATION_DATA_RUN_OPERATION_TYPES).sort()).toEqual([...kinds].sort());
		for (const kind of kinds) {
			expect(ORGANIZATION_DATA_RUN_OPERATION_TYPES[kind]).toBe(`ORG_${kind}`);
		}
		expect(ORGANIZATION_DATA_RUN_AGGREGATE_TYPE).toBe('organization');
	});

	it('keeps the limits the specification states', () => {
		expect(ORGANIZATION_STRUCTURE_LIMITS).toEqual({
			maxTreeLevels: 8,
			shortCodeMinLength: 2,
			shortCodeMaxLength: 10,
			archiveRetentionDays: 30,
			sandboxLifetimeDays: 30,
			sandboxReminderDays: 3
		});
	});

	it('names every refusal code by its value', () => {
		for (const [name, value] of Object.entries(OrganizationStructureErrorCode)) {
			expect(value).toBe(name);
		}
		expect(OrganizationStructureErrorCode.ORG_DEFAULT_ENFORCED).toBe('ORG_DEFAULT_ENFORCED');
	});

	it('declares a default value type for each kind of plugin setting, plus record pickers', () => {
		expect(Object.values(OrganizationDefaultValueType)).toEqual([
			'string',
			'number',
			'boolean',
			'json',
			'string[]',
			'record'
		]);
		expect(Object.values(OrganizationDefaultSource)).toContain(OrganizationDefaultSource.OWNER);
	});

	it('types a profile, a tree and a default the way the pages read them', () => {
		const profile: IOrganizationProfile = {
			tenantId: TENANT_ID,
			organizationId: ACME_UK,
			shortCode: 'AUK',
			commencedOn: '2025-01-01',
			isGroup: false,
			parentOrganizationId: ACME_GROUP,
			path: `${ACME_GROUP}/${ACME_UK}`,
			depth: 1,
			ownershipPercent: '80',
			ownedFrom: '2025-01-01',
			ownedUntil: null,
			consolidationMethod: ConsolidationMethod.FULL,
			kind: OrganizationKind.LIVE,
			setupProgress: 40,
			version: 3
		};
		const details: IOrganizationProfileDetails = {
			organization: { id: ACME_UK, name: 'Acme UK', currency: 'GBP' },
			country: 'GB',
			profile,
			reportingCurrency: 'EUR'
		};
		const tree: IOrganizationTree = {
			asOf: '2026-11-29',
			hiddenCount: 1,
			roots: [
				{
					organizationId: ACME_GROUP,
					name: 'Acme Group',
					shortCode: 'ACME',
					kind: OrganizationKind.LIVE,
					isGroup: true,
					parentOrganizationId: null,
					depth: 0,
					link: null,
					memberCount: 2,
					documentCount: 0,
					children: []
				}
			]
		};
		const term: IOrganizationDefaultValue = {
			key: 'selling.settlementTerm',
			area: OrganizationDefaultArea.SELLING,
			labelKey: 'ORGANIZATION_STRUCTURE.DEFAULTS.SETTLEMENT_TERM',
			type: OrganizationDefaultValueType.RECORD,
			value: 'net-30',
			source: OrganizationDefaultSource.ENFORCED,
			sourceOrganizationId: ACME_GROUP,
			required: true,
			fixed: false,
			overriddenValue: 'net-14'
		};

		expect(details.profile.parentOrganizationId).toBe(ACME_GROUP);
		expect(tree.roots[0].isGroup).toBe(true);
		expect(term.source).toBe('ENFORCED');
	});

	it('requires the record type of a record default, and of no other default', () => {
		const settlementTerm: IOrganizationDefaultDeclaration = {
			key: 'selling.settlementTerm',
			area: OrganizationDefaultArea.SELLING,
			labelKey: 'SELLING.SETTLEMENT_TERM',
			type: OrganizationDefaultValueType.RECORD,
			recordType: 'payment_term'
		};
		const reminderDays: IOrganizationDefaultDeclaration = {
			key: 'selling.reminderDays',
			area: OrganizationDefaultArea.SELLING,
			labelKey: 'SELLING.REMINDER_DAYS',
			type: OrganizationDefaultValueType.NUMBER
		};
		// @ts-expect-error A record default names the record type its picker offers.
		const withoutRecordType: IOrganizationDefaultDeclaration = {
			key: 'selling.priceList',
			area: OrganizationDefaultArea.SELLING,
			labelKey: 'SELLING.PRICE_LIST',
			type: OrganizationDefaultValueType.RECORD
		};
		// @ts-expect-error A value default picks no record.
		const valueWithRecordType: IOrganizationDefaultDeclaration = {
			key: 'selling.roundTotals',
			area: OrganizationDefaultArea.SELLING,
			labelKey: 'SELLING.ROUND_TOTALS',
			type: OrganizationDefaultValueType.BOOLEAN,
			recordType: 'payment_term'
		};

		expect(settlementTerm.recordType).toBe('payment_term');
		expect(reminderDays.recordType).toBeUndefined();
		expect(withoutRecordType.type).toBe('record');
		expect(valueWithRecordType.type).toBe('boolean');
	});

	it('types the contributions other features declare and the readers they call', async () => {
		const declaration: IOrganizationDefaultDeclaration = {
			key: 'stock.valuationMethod',
			area: OrganizationDefaultArea.STOCK,
			labelKey: 'STOCK.VALUATION_METHOD',
			type: OrganizationDefaultValueType.STRING,
			required: true,
			fixedOnceUsed: async () => true,
			validate: async (value) => {
				if (value === 'FIFO') {
					return undefined;
				}
				return 'Choose FIFO or average cost.';
			}
		};
		const shareable: IOrganizationShareableType = {
			recordType: 'organization_contact',
			owner: 'core',
			labelKey: 'CONTACTS.CUSTOMERS',
			route: 'pages/contacts/customers',
			canEdit: async () => true,
			usedOpen: async (organizationId, recordId) => [
				{ documentType: 'sales_order', documentId: recordId, number: 'SO-0042', organizationId }
			]
		};
		const step: IOrganizationSetupStepContribution = {
			key: 'numbering',
			order: 50,
			labelKey: 'BUSINESS_DOCUMENTS.SETUP.NUMBERING',
			status: async () => OrganizationSetupStepStatus.MISSING,
			propose: async () => ({
				key: 'numbering',
				creates: [],
				changes: [],
				payload: { pattern: '{SHORT}-{YYYY}-{####}' }
			}),
			apply: async (_scope, _proposal, options) => ({
				status: OrganizationSetupStepStatus.DONE,
				preview: options.preview,
				created: [],
				changed: []
			})
		};
		const handler: IOrganizationDataHandler<{ remove(ids: string[]): Promise<number> }> = {
			recordType: 'invoice',
			category: DataHandlerCategory.TRANSACTION,
			dependsOn: ['invoice_item'],
			count: async () => 12,
			export: async (slice, writer) => {
				await writer.write('invoice', [{ id: 'i1' }]);
				return { processed: 1, lastId: 'i1', done: slice.limit > 1 };
			},
			delete: async (manager) => ({ processed: await manager.remove(['i1']), lastId: 'i1', done: true }),
			anonymize: [{ field: 'notes', replaceWith: AnonymizationReplacement.TEXT }]
		};
		const tree: IOrganizationTreeReader = {
			ancestors: async () => [],
			descendants: async () => [],
			members: async () => []
		};
		const sharing: IOrganizationSharingReader = {
			filter: (recordType, scope) => ({
				sql: 'SELECT "recordId" FROM "organization_share_member" WHERE "recordType" = :recordType',
				parameters: { recordType, organizationId: scope.organizationId, tenantId: scope.tenantId }
			}),
			isShared: async () => true,
			assertShared: async () => undefined,
			organizationsOf: async () => [ACME_UK, ACME_DE]
		};

		expect(await declaration.validate('LIFO', SCOPE)).toBe('Choose FIFO or average cost.');
		expect(await shareable.usedOpen(ACME_DE, 'c1')).toHaveLength(1);
		expect(
			(
				await step.apply(
					SCOPE,
					await step.propose({ scope: SCOPE, countryCode: 'DE', industryKey: 'wholesale', answers: {} }),
					{ preview: true }
				)
			).preview
		).toBe(true);
		expect(
			await handler.delete({ remove: async (ids) => ids.length }, { ...SCOPE, afterId: null, limit: 1000 })
		).toEqual({
			processed: 1,
			lastId: 'i1',
			done: true
		});
		expect(await tree.members({ tenantId: TENANT_ID, organizationId: ACME_GROUP })).toEqual([]);
		expect(sharing.filter('organization_contact', SCOPE).parameters).toEqual({
			recordType: 'organization_contact',
			organizationId: ACME_UK,
			tenantId: TENANT_ID
		});
	});

	it('types the records of sharing, relationships, setup, data runs and the register', () => {
		const share: IOrganizationShare = {
			tenantId: TENANT_ID,
			organizationId: ACME_UK,
			recordType: 'organization_contact',
			recordId: 'c1',
			mode: ShareMode.GROUP,
			groupOrganizationId: ACME_GROUP,
			version: 1
		};
		const relationship: IOrganizationRelationship = {
			organizationId: ACME_UK,
			counterpartOrganizationId: ACME_DE,
			counterpartMode: CounterpartMode.DRAFT,
			pricePolicy: InterOrganizationPricePolicy.SAME_PRICE,
			eliminate: true
		};
		const run: IOrganizationSetupRun = {
			organizationId: ACME_DE,
			state: OrganizationSetupRunState.OPEN,
			countryCode: 'DE',
			industryKey: 'wholesale',
			answers: { employees: 12 },
			proposal: null,
			steps: [{ key: 'profile', status: OrganizationSetupStepStatus.DONE, actorKind: ActorTypeEnum.User }],
			actorKind: ActorTypeEnum.User,
			startedByUserId: MARIE
		};
		const deletion: IOrganizationDataRun = {
			organizationId: ACME_UK,
			kind: DataRunKind.TXN_DELETE,
			targetOrganizationId: ACME_UK,
			options: { excludeRecordTypes: ['accounting_journal'], demoSize: DemoDataSize.SMALL },
			report: { recordTypes: [], unhandledRecordTypes: [], addedDependents: [], blocked: false },
			planHash: 'a'.repeat(64),
			actorKind: ActorTypeEnum.User
		};
		const ordinary: IShareClass = {
			organizationId: ACME_UK,
			code: 'ORD',
			name: 'Ordinary',
			nominalValue: '1.00',
			currency: 'GBP',
			votesPerShare: '1',
			authorizedCount: null,
			issuedCount: 10000
		};
		const transfer: IShareTransaction = {
			organizationId: ACME_UK,
			kind: ShareTransactionKind.TRANSFER,
			state: ShareTransactionState.CONFIRMED,
			transactionDate: '2026-11-29',
			shareClassId: 'sc1',
			fromShareholderId: 'h1',
			toShareholderId: 'h2',
			count: 500,
			ranges: [{ from: 2001, to: 2500 }],
			pricePerShare: '4.00',
			amount: '2000.00',
			currency: 'GBP',
			version: 1
		};
		const holdings: IShareHoldingsReport = {
			asOf: '2026-11-29',
			holdings: [
				{
					shareholderId: 'h1',
					shareClassId: 'sc1',
					count: 9500,
					ranges: [
						{ from: 1, to: 2000 },
						{ from: 2501, to: 10000 }
					],
					percentOfIssued: '95',
					percentOfVotes: '95'
				}
			]
		};

		const transferred = transfer.ranges.reduce((sum, range) => sum + range.to - range.from + 1, 0);
		expect(transferred).toBe(transfer.count);
		expect(share.mode).toBe('GROUP');
		expect(relationship.eliminate).toBe(true);
		expect(run.steps[0].status).toBe('DONE');
		expect(deletion.report.blocked).toBe(false);
		expect(ordinary.issuedCount - holdings.holdings[0].count).toBe(transfer.count);
	});
});
