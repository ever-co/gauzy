import {
	BusinessDocumentState,
	DocumentAction,
	DocumentActorKind,
	DocumentFindingSeverity,
	IBusinessDocumentEvent
} from './business-document.model';
import {
	ASSET_DEPRECIATION_RUN_OPERATION_TYPE,
	AssetAccountingState,
	AssetAccountRole,
	AssetAction,
	AssetAuditCondition,
	AssetAuditDiscrepancyKind,
	AssetAuditScanResult,
	AssetAuditSessionStatus,
	AssetCapitalizationLineType,
	AssetCategoryKind,
	AssetDepreciationMethod,
	AssetDisposalKind,
	AssetDisposalReason,
	AssetDocumentType,
	AssetItemGrouping,
	AssetJournalGrouping,
	AssetLockedPeriodHandling,
	AssetMaintenanceKind,
	AssetMaintenanceOccurrenceState,
	AssetMovementPurpose,
	AssetOperationalState,
	AssetOwnership,
	AssetRepairStatus,
	AssetRevisionReason,
	AssetScheduleLineStatus,
	AssetScheduleRevisionStatus,
	AssetUsageSource,
	AssetValueAdjustmentKind,
	FIXED_ASSET_EVENT_NAMES,
	FixedAssetErrorCode,
	FixedAssetEventName,
	IAsset,
	IAssetAuditScanOutcome,
	IAssetAuditSession,
	IAssetBook,
	IAssetCapitalization,
	IAssetCategory,
	IAssetDepreciationLine,
	IAssetDepreciationRun,
	IAssetDepreciationRunPreview,
	IAssetDisposal,
	IAssetDocumentEvent,
	IAssetEffectsPreview,
	IAssetItemRule,
	IAssetLease,
	IAssetMaintenanceOccurrence,
	IAssetMaintenancePlan,
	IAssetMovement,
	IAssetRepair,
	IAssetScheduleRevision,
	IAssetUsageReading,
	IAssetValueAdjustment,
	IFixedAssetEventPayloads,
	IFixedAssetSettings
} from './fixed-asset.model';
import { OperationStatus } from './operation.model';
import { RecurrenceFrequency } from './recurrence.model';

const TENANT_ID = '3b5e7a10-0000-4000-8000-000000000001';
const ACME = '3b5e7a10-0000-4000-8000-000000000002';
const VAN = '3b5e7a10-0000-4000-8000-000000000003';
const VEHICLES = '3b5e7a10-0000-4000-8000-000000000004';
const BOOK = '3b5e7a10-0000-4000-8000-000000000005';
const REVISION = '3b5e7a10-0000-4000-8000-000000000006';
const LINE = '3b5e7a10-0000-4000-8000-000000000007';
const MARIE = '3b5e7a10-0000-4000-8000-000000000008';
const SCOPE = { tenantId: TENANT_ID, organizationId: ACME };

/** The event of an asset document, with the amounts it hands to the posting rules. */
function documentEvent(
	type: AssetDocumentType,
	state: BusinessDocumentState,
	amounts: IAssetDocumentEvent['posting']['amounts'] = []
): IAssetDocumentEvent {
	return {
		document: {
			type,
			id: '3b5e7a10-0000-4000-8000-000000000020',
			indexId: '3b5e7a10-0000-4000-8000-000000000021',
			number: '2026-0007',
			version: 2,
			state,
			tenantId: TENANT_ID,
			organizationId: ACME,
			documentDate: '2026-12-01',
			currency: 'EUR',
			rootId: '3b5e7a10-0000-4000-8000-000000000020'
		},
		links: [],
		actor: { kind: DocumentActorKind.SYSTEM },
		posting: { currency: 'EUR', amounts }
	};
}

const DEPRECIATION_EVENT = documentEvent(AssetDocumentType.DEPRECIATION, BusinessDocumentState.CONFIRMED, [
	{
		assetId: VAN,
		categoryId: VEHICLES,
		role: AssetAccountRole.DEPRECIATION_EXPENSE,
		amount: '500',
		line: { lineId: LINE, postingGeneration: 0, periodStart: '2026-11-01', periodEnd: '2026-11-30' }
	},
	{
		assetId: VAN,
		categoryId: VEHICLES,
		role: AssetAccountRole.ACCUMULATED_DEPRECIATION,
		amount: '-500',
		line: { lineId: LINE, postingGeneration: 0, periodStart: '2026-11-01', periodEnd: '2026-11-30' }
	}
]);

/** One payload per event: a name without a payload, or a payload of the wrong shape, does not compile. */
const SAMPLE_EVENTS: { [Name in FixedAssetEventName]: IFixedAssetEventPayloads[Name] } = {
	'document.asset.confirmed': documentEvent(AssetDocumentType.ASSET, BusinessDocumentState.CONFIRMED, [
		{ assetId: VAN, categoryId: VEHICLES, role: AssetAccountRole.ASSET_COST, amount: '30000' }
	]),
	'document.asset.cancelled': documentEvent(AssetDocumentType.ASSET, BusinessDocumentState.CANCELLED),
	'document.asset_movement.confirmed': documentEvent(AssetDocumentType.MOVEMENT, BusinessDocumentState.CONFIRMED),
	'document.asset_movement.cancelled': documentEvent(AssetDocumentType.MOVEMENT, BusinessDocumentState.CANCELLED),
	'document.asset_capitalization.confirmed': documentEvent(
		AssetDocumentType.CAPITALIZATION,
		BusinessDocumentState.CONFIRMED
	),
	'document.asset_capitalization.cancelled': documentEvent(
		AssetDocumentType.CAPITALIZATION,
		BusinessDocumentState.CANCELLED
	),
	'document.asset_repair.confirmed': documentEvent(AssetDocumentType.REPAIR, BusinessDocumentState.CONFIRMED),
	'document.asset_repair.cancelled': documentEvent(AssetDocumentType.REPAIR, BusinessDocumentState.CANCELLED),
	'document.asset_value_adjustment.confirmed': documentEvent(
		AssetDocumentType.VALUE_ADJUSTMENT,
		BusinessDocumentState.CONFIRMED
	),
	'document.asset_value_adjustment.cancelled': documentEvent(
		AssetDocumentType.VALUE_ADJUSTMENT,
		BusinessDocumentState.CANCELLED
	),
	'document.asset_disposal.confirmed': documentEvent(AssetDocumentType.DISPOSAL, BusinessDocumentState.CONFIRMED),
	'document.asset_disposal.cancelled': documentEvent(AssetDocumentType.DISPOSAL, BusinessDocumentState.CANCELLED),
	'document.asset_lease_period.confirmed': documentEvent(
		AssetDocumentType.LEASE_PERIOD,
		BusinessDocumentState.CONFIRMED
	),
	'document.asset_lease_period.cancelled': documentEvent(
		AssetDocumentType.LEASE_PERIOD,
		BusinessDocumentState.CANCELLED
	),
	'document.asset_depreciation.confirmed': DEPRECIATION_EVENT,
	'fixed_assets.asset.custody_acknowledged': {
		assetId: VAN,
		movementId: '3b5e7a10-0000-4000-8000-000000000022',
		movementLineId: '3b5e7a10-0000-4000-8000-000000000023',
		employeeId: MARIE,
		acknowledgedAt: '2026-12-02T08:15:00.000Z'
	},
	'fixed_assets.asset.maintenance_due': {
		assetId: VAN,
		maintenanceTaskId: '3b5e7a10-0000-4000-8000-000000000024',
		occurrenceId: '3b5e7a10-0000-4000-8000-000000000025',
		dueOn: '2027-01-04',
		taskId: '3b5e7a10-0000-4000-8000-000000000026',
		visitId: null
	},
	'fixed_assets.asset.insurance_expiring': {
		assetId: VAN,
		policyId: '3b5e7a10-0000-4000-8000-000000000027',
		endOn: '2027-01-31'
	},
	'fixed_assets.asset.fully_depreciated': {
		assetId: VAN,
		assetBookId: BOOK,
		ledgerBookId: null,
		periodEnd: '2031-05-31'
	},
	'fixed_assets.asset.schedule_revised': {
		assetId: VAN,
		assetBookId: BOOK,
		revisionId: REVISION,
		revisionNo: 2,
		reason: AssetRevisionReason.REPAIR
	},
	'fixed_assets.audit.scan_recorded': {
		sessionId: '3b5e7a10-0000-4000-8000-000000000028',
		recordedCount: 3,
		foundCount: 41,
		expectedCount: 60
	},
	'fixed_assets.audit.closed': {
		sessionId: '3b5e7a10-0000-4000-8000-000000000028',
		expectedCount: 60,
		foundCount: 58,
		discrepancyCount: 3
	}
};

/** The stored columns the plan gives a width, and the enums whose values they hold. */
const STORED_ENUMS: Array<{ column: string; width: number; values: string[] }> = [
	{ column: 'asset_category.kind', width: 16, values: Object.values(AssetCategoryKind) },
	{ column: 'asset_category_account.role', width: 32, values: Object.values(AssetAccountRole) },
	{ column: 'asset_category_book_rule.method', width: 24, values: Object.values(AssetDepreciationMethod) },
	{ column: 'asset_item_rule.grouping', width: 16, values: Object.values(AssetItemGrouping) },
	{ column: 'asset.kind', width: 16, values: Object.values(AssetCategoryKind) },
	{ column: 'asset.accountingState', width: 24, values: Object.values(AssetAccountingState) },
	{ column: 'asset.operationalState', width: 24, values: Object.values(AssetOperationalState) },
	{ column: 'asset.ownership', width: 16, values: Object.values(AssetOwnership) },
	{ column: 'asset_schedule_revision.reason', width: 32, values: Object.values(AssetRevisionReason) },
	{ column: 'asset_schedule_revision.status', width: 16, values: Object.values(AssetScheduleRevisionStatus) },
	{ column: 'asset_depreciation_line.status', width: 16, values: Object.values(AssetScheduleLineStatus) },
	{ column: 'asset_usage_reading.source', width: 16, values: Object.values(AssetUsageSource) },
	{ column: 'asset_disposal.reason', width: 24, values: Object.values(AssetDisposalReason) }
];

/** Every enum of the file whose values travel in requests, rows or events under their own names. */
const NAMED_ENUMS: Record<string, Record<string, string>> = {
	AssetAccountingState,
	AssetAccountRole,
	AssetAction,
	AssetAuditCondition,
	AssetAuditDiscrepancyKind,
	AssetAuditScanResult,
	AssetAuditSessionStatus,
	AssetCapitalizationLineType,
	AssetCategoryKind,
	AssetDepreciationMethod,
	AssetDisposalKind,
	AssetDisposalReason,
	AssetItemGrouping,
	AssetJournalGrouping,
	AssetLockedPeriodHandling,
	AssetMaintenanceKind,
	AssetMaintenanceOccurrenceState,
	AssetMovementPurpose,
	AssetOperationalState,
	AssetOwnership,
	AssetRepairStatus,
	AssetRevisionReason,
	AssetScheduleLineStatus,
	AssetScheduleRevisionStatus,
	AssetUsageSource,
	AssetValueAdjustmentKind,
	FixedAssetErrorCode
};

describe('fixed asset contracts', () => {
	it('fits every stored enum value in the width of its column', () => {
		const tooWide = STORED_ENUMS.flatMap(({ column, width, values }) =>
			values.filter((value) => value.length > width).map((value) => `${column}: ${value}`)
		);

		expect(tooWide).toEqual([]);
	});

	it('names every enum member by its value', () => {
		const different = Object.entries(NAMED_ENUMS).flatMap(([name, members]) =>
			Object.entries(members)
				.filter(([member, value]) => member !== value)
				.map(([member]) => `${name}.${member}`)
		);

		expect(different).toEqual([]);
	});

	it('gives every event one payload', () => {
		const names = Object.values(FIXED_ASSET_EVENT_NAMES);

		expect(new Set(names).size).toBe(names.length);
		expect(Object.keys(SAMPLE_EVENTS).sort()).toEqual([...names].sort());
	});

	it('announces each asset document under the name of its type, and a depreciation only when it is posted', () => {
		const documentEvents = Object.values(FIXED_ASSET_EVENT_NAMES).filter((name) => name.startsWith('document.'));
		const expected = Object.values(AssetDocumentType).flatMap((type) => {
			if (type === AssetDocumentType.DEPRECIATION) {
				return [`document.${type}.confirmed`];
			}
			return [`document.${type}.confirmed`, `document.${type}.cancelled`];
		});
		const ownEvents = Object.values(FIXED_ASSET_EVENT_NAMES).filter((name) => !name.startsWith('document.'));

		expect([...documentEvents].sort()).toEqual([...expected].sort());
		for (const name of ownEvents) {
			expect(name).toMatch(/^fixed_assets\.(asset|audit)\.[a-z_]+$/);
		}
	});

	it('hands the posting rules amounts by account role that a consumer of any document event can read', () => {
		const event: IBusinessDocumentEvent = DEPRECIATION_EVENT;
		const roles = DEPRECIATION_EVENT.posting.amounts.map(({ role, amount }) => [role, amount]);

		expect(event.document.type).toBe('asset_depreciation');
		expect(roles).toEqual([
			[AssetAccountRole.DEPRECIATION_EXPENSE, '500'],
			[AssetAccountRole.ACCUMULATED_DEPRECIATION, '-500']
		]);
	});

	it('types an asset with its category, book and schedule the way the pages read them', () => {
		const category: IAssetCategory = {
			tenantId: TENANT_ID,
			code: 'VEH',
			name: 'Vehicles',
			kind: AssetCategoryKind.TANGIBLE,
			isDepreciable: true,
			usesWorkInProgress: false,
			lendableByDefault: true,
			accounts: [
				{ ...SCOPE, categoryId: VEHICLES, role: AssetAccountRole.ASSET_COST, ledgerAccountId: 'account-0500' }
			],
			bookRules: [
				{
					...SCOPE,
					categoryId: VEHICLES,
					ledgerBookId: null,
					method: AssetDepreciationMethod.STRAIGHT_LINE,
					periods: 60,
					periodMonths: 1,
					salvagePercent: '10',
					dailyProration: false
				}
			],
			version: 1
		};
		const lines: IAssetDepreciationLine[] = [
			{
				...SCOPE,
				assetBookId: BOOK,
				revisionId: REVISION,
				sequence: 1,
				periodStart: '2026-06-01',
				periodEnd: '2026-06-30',
				amount: '450',
				accumulatedAfter: '450',
				netBookValueAfter: '29550',
				isEstimated: false,
				status: AssetScheduleLineStatus.POSTED,
				postedOn: '2026-06-30',
				postingGeneration: 0
			}
		];
		const revision: IAssetScheduleRevision = {
			...SCOPE,
			assetBookId: BOOK,
			revisionNo: 1,
			reason: AssetRevisionReason.INITIAL,
			status: AssetScheduleRevisionStatus.ACTIVE,
			lines
		};
		const book: IAssetBook = {
			...SCOPE,
			assetId: VAN,
			ledgerBookId: null,
			method: 'COUNTRY_PACK_METHOD',
			periods: 60,
			periodMonths: 1,
			dailyProration: false,
			startDate: '2026-06-01',
			salvageValue: '3000',
			openingAccumulated: '0',
			openingPeriodsBooked: 0,
			costBasis: '30000',
			accumulatedPosted: '450',
			netBookValue: '29550',
			activeRevisionId: REVISION,
			lastPostedPeriodEnd: '2026-06-30'
		};
		const van: IAsset = {
			...SCOPE,
			id: VAN,
			number: '2026-0001',
			name: null,
			categoryId: VEHICLES,
			category,
			kind: AssetCategoryKind.TANGIBLE,
			equipmentId: 'equipment-1',
			accountingState: AssetAccountingState.IN_SERVICE,
			operationalState: AssetOperationalState.IN_CUSTODY,
			custodianEmployeeId: MARIE,
			awaitingAcknowledgement: true,
			acquisitionDate: '2026-05-28',
			inServiceDate: '2026-06-01',
			cost: '30000',
			currency: 'EUR',
			organizationCurrency: 'EUR',
			exchangeRate: '1',
			costInOrganizationCurrency: '30000',
			quantity: '1',
			isExisting: false,
			ownership: AssetOwnership.ORGANIZATION,
			labelCode: 'A7K2M9',
			maintenanceRequired: true,
			books: [book],
			version: 4
		};
		const rule: IAssetItemRule = {
			...SCOPE,
			variantId: 'variant-1',
			categoryId: VEHICLES,
			grouping: AssetItemGrouping.PER_UNIT
		};
		const reading: IAssetUsageReading = {
			...SCOPE,
			assetId: VAN,
			readingDate: '2026-06-30',
			units: '1250',
			source: AssetUsageSource.VEHICLE_LOG,
			sourceRef: 'vehicle-log-1'
		};

		expect(van.books[0].method).toBe('COUNTRY_PACK_METHOD');
		expect(revision.lines[0].netBookValueAfter).toBe(book.netBookValue);
		expect(rule.categoryId).toBe(van.categoryId);
		expect(reading.source).toBe('VEHICLE_LOG');
	});

	it('gives an asset document only the states it can reach', () => {
		const movement: IAssetMovement = {
			...SCOPE,
			movedOn: new Date('2026-12-01T09:00:00Z'),
			status: BusinessDocumentState.CONFIRMED,
			version: 1,
			lines: [
				{
					...SCOPE,
					movementId: 'movement-1',
					assetId: VAN,
					purpose: AssetMovementPurpose.HAND_OVER,
					fromLocationId: 'garage',
					toLocationId: 'garage',
					toCustodianEmployeeId: MARIE
				}
			]
		};
		const amended: IAssetMovement = {
			...movement,
			// @ts-expect-error An asset document is cancelled and entered again, never amended.
			status: BusinessDocumentState.AMENDED
		};

		expect(movement.lines[0].purpose).toBe('HAND_OVER');
		expect(amended.status).toBe('AMENDED');
	});

	it('types the documents of an asset, its lease, maintenance and audit', () => {
		const capitalization: IAssetCapitalization = {
			...SCOPE,
			targetAssetId: VAN,
			capitalizedOn: '2026-12-01',
			status: BusinessDocumentState.DRAFT,
			total: '1200',
			costChanged: false,
			version: 1,
			lines: [
				{
					...SCOPE,
					capitalizationId: 'capitalization-1',
					lineType: AssetCapitalizationLineType.STOCK,
					variantId: 'variant-2',
					stockLocationId: 'garage',
					quantity: '2',
					amount: '1200'
				}
			]
		};
		const repair: IAssetRepair = {
			...SCOPE,
			assetId: VAN,
			failedOn: new Date('2026-12-01T09:00:00Z'),
			status: AssetRepairStatus.OPEN,
			addToAssetValue: false,
			extraPeriods: 0,
			totalCost: '0',
			version: 1
		};
		const impairment: IAssetValueAdjustment = {
			...SCOPE,
			assetId: VAN,
			assetBookId: BOOK,
			kind: AssetValueAdjustmentKind.IMPAIRMENT,
			effectiveOn: '2026-12-31',
			valueBefore: '26850',
			valueAfter: '20000',
			difference: '-6850',
			recoverableAmount: '20000',
			evidence: { indicators: ['ACCIDENT'] },
			status: BusinessDocumentState.DRAFT,
			version: 1
		};
		const scrap: IAssetDisposal = {
			...SCOPE,
			assetId: VAN,
			kind: AssetDisposalKind.SCRAP,
			reason: AssetDisposalReason.WORN_OUT,
			disposedOn: '2031-06-01',
			quantity: '1',
			proceeds: '0',
			netBookValue: '3000',
			result: '-3000',
			status: BusinessDocumentState.CONFIRMED,
			version: 2
		};
		const lease: IAssetLease = {
			...SCOPE,
			assetId: 'asset-2',
			vendorId: 'vendor-1',
			startOn: '2027-01-01',
			endOn: '2029-12-31',
			paymentAmount: '900',
			paymentEveryMonths: 1,
			discountRate: '4.5',
			initialCosts: '0',
			exempt: false,
			initialLiability: '30300.12',
			status: BusinessDocumentState.CONFIRMED,
			version: 1
		};
		const plan: IAssetMaintenancePlan = {
			...SCOPE,
			assetId: VAN,
			teamId: 'team-1',
			version: 1,
			tasks: [
				{
					...SCOPE,
					planId: 'plan-1',
					name: 'Yearly inspection',
					kind: AssetMaintenanceKind.INSPECTION,
					recurrence: { frequency: RecurrenceFrequency.YEARLY, startOn: '2027-01-04' },
					startOn: '2027-01-04',
					certificateRequired: true,
					takesOutOfService: true,
					external: false
				}
			]
		};
		const occurrence: IAssetMaintenanceOccurrence = {
			...SCOPE,
			maintenanceTaskId: 'maintenance-task-1',
			dueOn: '2027-01-04',
			taskId: 'task-1',
			state: AssetMaintenanceOccurrenceState.PLANNED
		};
		const session: IAssetAuditSession = {
			...SCOPE,
			name: 'Year end',
			scope: { locationIds: ['garage'] },
			status: AssetAuditSessionStatus.CLOSED,
			expectedCount: 2,
			summary: {
				expectedCount: 2,
				foundCount: 1,
				discrepancies: [{ kind: AssetAuditDiscrepancyKind.MISSING, assetId: VAN, expectedLocationId: 'garage' }]
			},
			version: 2
		};
		const outcome: IAssetAuditScanOutcome = {
			clientScanId: 'phone-1:7',
			result: AssetAuditScanResult.ALREADY_RECORDED,
			assetId: VAN
		};

		expect(capitalization.lines[0].amount).toBe(capitalization.total);
		expect([repair.status, impairment.kind, scrap.reason]).toEqual(['OPEN', 'IMPAIRMENT', 'WORN_OUT']);
		expect(lease.exempt).toBe(false);
		expect(plan.tasks[0].recurrence.startOn).toBe(occurrence.dueOn);
		expect(session.summary.discrepancies).toHaveLength(1);
		expect(outcome.result).toBe('ALREADY_RECORDED');
	});

	it('previews journals, stock and schedules, and says which part did not answer', () => {
		const preview: IAssetEffectsPreview = {
			ref: { type: AssetDocumentType.ASSET, id: VAN, organizationId: ACME },
			action: DocumentAction.CONFIRM,
			ledger: {
				isAvailable: true,
				entries: [
					{
						postingDate: '2026-06-01',
						currency: 'EUR',
						lines: [
							{ role: AssetAccountRole.ASSET_COST, debit: '30000', credit: '0' },
							{ role: null, accountLabel: 'Received, not billed', debit: '0', credit: '30000' }
						]
					}
				]
			},
			stock: { isAvailable: false, entries: [] },
			schedules: [
				{
					assetId: VAN,
					depreciableAmount: '450',
					before: [],
					after: [
						{
							sequence: 1,
							periodStart: '2026-06-01',
							periodEnd: '2026-06-30',
							amount: '450',
							accumulatedAfter: '450',
							netBookValueAfter: '29550'
						}
					]
				}
			],
			findings: [
				{
					code: FixedAssetErrorCode.ASSET_ACCOUNT_ROLE_MISSING,
					severity: DocumentFindingSeverity.BLOCK,
					source: 'fixed-assets',
					message: 'Depreciation expense has no account.'
				}
			]
		};
		const split: IAssetEffectsPreview = { ...preview, action: AssetAction.SPLIT };

		expect(preview.stock.isAvailable).toBe(false);
		expect(split.action).toBe('SPLIT');
	});

	it('runs depreciation as a core operation that keeps its scope and outcome', () => {
		const run: IAssetDepreciationRun = {
			...SCOPE,
			type: ASSET_DEPRECIATION_RUN_OPERATION_TYPE,
			status: OperationStatus.COMPLETED,
			input: { organizationIds: [ACME], upTo: '2026-12-31' },
			result: {
				postedCount: 1,
				skippedCount: 0,
				failedCount: 0,
				totals: [{ organizationId: ACME, categoryId: VEHICLES, lineCount: 1, amount: '450', currency: 'EUR' }]
			},
			attemptCount: 1,
			maxAttempts: 3
		};
		const preview: IAssetDepreciationRunPreview = {
			upTo: '2026-12-31',
			totals: run.result.totals,
			skipped: [{ lineId: LINE, assetId: VAN, lock: 'June 2026 is closed', postsOn: '2026-07-01' }],
			failures: [
				{
					lineId: LINE,
					assetId: VAN,
					code: FixedAssetErrorCode.ASSET_ACCOUNT_ROLE_MISSING,
					message: 'Depreciation expense has no account.',
					role: AssetAccountRole.DEPRECIATION_EXPENSE
				}
			]
		};

		expect(run.type).toBe('ASSET_DEPRECIATION_RUN');
		expect(preview.totals).toBe(run.result.totals);
	});

	it('types the settings of an organization', () => {
		const settings: IFixedAssetSettings = {
			automaticPosting: true,
			journalGrouping: AssetJournalGrouping.PER_LINE,
			lockedPeriodHandling: AssetLockedPeriodHandling.POST_ON_FIRST_OPEN_DAY,
			acknowledgementEscalationDays: 5,
			idleDays: 90
		};

		expect(Object.keys(settings)).toHaveLength(5);
	});
});
