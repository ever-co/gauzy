import {
	AmendmentNaming,
	BulkItemStatus,
	BusinessDocumentLineState,
	BusinessDocumentOperationType,
	BusinessDocumentState,
	ChangeSetState,
	DocumentAction,
	DocumentActorKind,
	DocumentCreationMode,
	DocumentEffectArea,
	DocumentFindingCode,
	DocumentFindingSeverity,
	DocumentLinkKind,
	DocumentLinkState,
	DocumentNaming,
	DocumentNumberOn,
	DocumentRecurrenceRunOutcome,
	DocumentRecurrenceState,
	DocumentRollUp,
	IBusinessDocumentAdapter,
	IBusinessDocumentEngine,
	IBusinessDocumentEvent,
	IBusinessDocumentSnapshot,
	IBusinessDocumentTypeRegistration,
	IDocumentActionResult,
	IDocumentActor,
	IDocumentRecurrence,
	IDocumentRef,
	IRecurrenceRule,
	NumberRecordState,
	NumberingDateBasis,
	RecurrenceCatchUp,
	RecurrenceFrequency,
	RecurrenceHolidayPolicy,
	RuleOwnerType,
	ITotalsSnapshot,
	ITotalsSummary,
	ToleranceSubjectType,
	TotalsStage
} from '../index';

/** A manager of its own, so the spec proves the contract carries the owner's manager type through. */
interface AcmeManager {
	readonly transactionId: string;
}

const ORDER: IDocumentRef = { type: 'acme_order', id: 'order-1', organizationId: 'organization-1' };

const SNAPSHOT: IBusinessDocumentSnapshot = {
	ref: ORDER,
	version: 1,
	documentDate: '2026-11-29',
	currency: 'EUR',
	party: { type: 'CONTACT', id: 'contact-marie' },
	lines: [{ sourceLineId: 'line-1', lineNo: 1, quantity: '100', unitPrice: '9.80' }]
};

function actionResult(): IDocumentActionResult {
	return {
		document: {
			type: ORDER.type,
			sourceId: ORDER.id,
			organizationId: ORDER.organizationId,
			state: BusinessDocumentState.CONFIRMED,
			version: 2,
			rootId: 'index-1',
			amendmentNo: 0,
			documentDate: SNAPSHOT.documentDate,
			isOnHold: false,
			isOutOfDate: false
		},
		version: 2,
		findings: [],
		warnings: []
	};
}

const ADAPTER: IBusinessDocumentAdapter<AcmeManager> = {
	snapshot: async (manager: AcmeManager) => ({ ...SNAPSHOT, data: { transactionId: manager.transactionId } }),
	apply: async () => undefined,
	perform: async () => actionResult()
};

describe('business document contract', () => {
	it('lets an owner register a type with only the required members and its own manager type', () => {
		const registration: IBusinessDocumentTypeRegistration<AcmeManager> = {
			type: 'acme_order',
			owner: '@acme/plugin-orders',
			preexisting: true,
			labelKey: 'ACME.ORDER',
			route: '/pages/acme/orders/:id',
			permissions: { view: 'ACME_ORDERS_VIEW', create: 'ACME_ORDERS_CREATE', confirm: 'ACME_ORDERS_EDIT' },
			numbering: {
				seriesKeyBase: 'acme_order',
				defaultPattern: 'SO-{#####}',
				numberOn: DocumentNumberOn.CONFIRM,
				naming: DocumentNaming.SERIES,
				gapFreeAllowed: false
			},
			hasLines: true,
			sources: [
				{
					from: 'acme_quotation',
					kind: DocumentLinkKind.QUOTES,
					rollUp: DocumentRollUp.ORDERED,
					lineLevel: true
				}
			],
			recurrence: { dateFields: ['documentDate'], periodFields: [['serviceFrom', 'serviceTo']] },
			amendable: true,
			closable: true,
			holdable: false,
			adapter: ADAPTER
		};

		expect(registration.adapter).toBe(ADAPTER);
		expect(registration.sources?.[0].kind).toBe('QUOTES');
	});

	it('passes the manager an owner gave to its own adapter', async () => {
		const snapshot = await ADAPTER.snapshot({ transactionId: 'tx-42' }, ORDER);

		expect(snapshot.data).toEqual({ transactionId: 'tx-42' });
	});

	it('builds a document recurrence on the shared recurrence rule', () => {
		const recurrence: IDocumentRecurrence = {
			frequency: RecurrenceFrequency.MONTHLY,
			startOn: '2026-12-31',
			dayOfMonth: -1,
			maxOccurrences: 12,
			originDocumentId: 'index-1',
			documentType: 'acme_invoice',
			timeZone: 'Europe/Paris',
			skipDates: ['2027-12-31'],
			holidayPolicy: RecurrenceHolidayPolicy.NONE,
			catchUp: RecurrenceCatchUp.LATEST,
			occurrenceCount: 0,
			mode: DocumentCreationMode.DRAFT,
			state: DocumentRecurrenceState.ACTIVE,
			ownerUserId: 'user-marie',
			failureCount: 0
		};
		const rule: IRecurrenceRule = recurrence;

		expect(rule.frequency).toBe('MONTHLY');
	});

	it('carries the links and the actor of an action in its event', () => {
		const event: IBusinessDocumentEvent = {
			document: {
				type: ORDER.type,
				id: ORDER.id,
				indexId: 'index-1',
				number: 'SO-00042',
				version: 2,
				state: BusinessDocumentState.CONFIRMED,
				tenantId: 'tenant-1',
				organizationId: ORDER.organizationId,
				documentDate: '2026-11-29',
				rootId: 'index-1'
			},
			links: [
				{
					kind: DocumentLinkKind.QUOTES,
					sourceType: 'acme_quotation',
					sourceId: 'quotation-1',
					quantity: '100'
				}
			],
			actor: { kind: DocumentActorKind.AGENT, userId: 'user-marie' }
		};

		expect(event.links).toHaveLength(1);
	});
});

describe('business document totals', () => {
	const SUMMARY: ITotalsSummary = {
		currency: 'EUR',
		stages: [],
		netAmount: '980.00',
		discountAmount: '0.00',
		taxAmount: '196.00',
		chargesAmount: '0.00',
		roundingAdjustment: '0.00',
		grandTotal: '1176.00',
		advanceAmount: '0.00',
		amountDue: '1176.00'
	};

	it('answers totals without a version from the pure call, and the snapshot adds the frozen version', async () => {
		const totals: IBusinessDocumentEngine['totals'] = async (input) => {
			expect(input.currency).toBe('EUR');
			return SUMMARY;
		};
		const summary = await totals({
			documentType: 'acme_order',
			organizationId: 'organization-1',
			currency: 'EUR',
			documentDate: '2026-11-29',
			lines: []
		});
		const snapshot: ITotalsSnapshot = { ...summary, version: 2 };
		// @ts-expect-error a snapshot is frozen for one version
		const unversioned: ITotalsSnapshot = SUMMARY;

		expect(summary).not.toHaveProperty('version');
		expect(snapshot.version).toBe(2);
		expect(unversioned.grandTotal).toBe('1176.00');
	});
});

describe('business document actor', () => {
	it('requires the account an agent acts through, and lets the platform act without one', () => {
		const agent: IDocumentActor = { kind: DocumentActorKind.AGENT, userId: 'user-marie' };
		const system: IDocumentActor = { kind: DocumentActorKind.SYSTEM };
		// @ts-expect-error an agent action names the user or service account behind it
		const anonymousAgent: IDocumentActor = { kind: DocumentActorKind.AGENT };
		// @ts-expect-error a user action names its user
		const anonymousUser: IDocumentActor = { kind: DocumentActorKind.USER };

		expect([agent, system, anonymousAgent, anonymousUser].map((actor) => actor.kind)).toEqual([
			'AGENT',
			'SYSTEM',
			'AGENT',
			'USER'
		]);
	});
});

describe('business document enums', () => {
	it('keeps every stored value', () => {
		expect(Object.values(BusinessDocumentState)).toEqual(['DRAFT', 'CONFIRMED', 'CANCELLED', 'AMENDED', 'CLOSED']);
		expect(Object.values(BusinessDocumentLineState)).toEqual(['OPEN', 'COMPLETED', 'CLOSED']);
		expect(Object.values(DocumentLinkKind)).toEqual([
			'QUOTES',
			'FULFILS',
			'RECEIVES',
			'BILLS',
			'RETURNS',
			'REQUESTS',
			'CALLS_OFF',
			'PAYS',
			'COPIES',
			'RECURS',
			'AMENDS',
			'COUNTERPART'
		]);
		expect(Object.values(DocumentLinkState)).toEqual(['PENDING', 'ACTIVE', 'RELEASED']);
		expect(Object.values(DocumentRollUp)).toEqual([
			'ORDERED',
			'REQUESTED',
			'DELIVERED',
			'RECEIVED',
			'BILLED',
			'RETURNED',
			'PICKED',
			'PACKED',
			'INSTALLED',
			'PAID'
		]);
		expect(Object.values(DocumentEffectArea)).toEqual(['LEDGER', 'STOCK', 'TAX', 'OPEN_ITEMS', 'COMMITMENTS']);
		expect(Object.values(DocumentAction)).toEqual([
			'CONFIRM',
			'CANCEL',
			'HOLD',
			'RELEASE',
			'CLOSE',
			'REOPEN',
			'AMEND',
			'CHANGE_SET',
			'DELETE'
		]);
		expect(Object.values(BusinessDocumentOperationType)).toEqual([
			'BUSINESS_DOCUMENT_CONFIRM',
			'BUSINESS_DOCUMENT_CANCEL',
			'BUSINESS_DOCUMENT_CANCEL_CHAIN',
			'BUSINESS_DOCUMENT_BULK'
		]);
		expect(Object.values(DocumentFindingSeverity)).toEqual(['BLOCK', 'WARN']);
		expect(Object.values(DocumentFindingCode)).toHaveLength(20);
		expect(Object.values(RecurrenceHolidayPolicy)).toEqual(['NONE', 'SKIP', 'NEXT_WORKING_DAY']);
		expect(Object.values(RecurrenceCatchUp)).toEqual(['ALL', 'LATEST', 'NONE']);
	});

	it('runs the totals stages in the pipeline order', () => {
		expect(Object.values(TotalsStage)).toEqual([
			'LINES',
			'PRICING',
			'DOCUMENT_DISCOUNT',
			'TAXES',
			'CHARGES',
			'ROUNDING',
			'TOTALS'
		]);
	});

	it('gives every value a column of the plan can hold', () => {
		const columns: Array<[string, Record<string, string>, number]> = [
			['business_document.state', BusinessDocumentState, 12],
			['business_document.actorKind', DocumentActorKind, 8],
			['business_document_line.state', BusinessDocumentLineState, 10],
			['business_document_link.kind', DocumentLinkKind, 12],
			['business_document_link.rollUp', DocumentRollUp, 12],
			['business_document_link.state', DocumentLinkState, 10],
			['business_document_series.numberOn', DocumentNumberOn, 8],
			['business_document_series.dateBasis', NumberingDateBasis, 16],
			['business_document_series.amendmentNaming', AmendmentNaming, 8],
			['business_document_number.state', NumberRecordState, 8],
			['business_document_tolerance.subjectType', ToleranceSubjectType, 12],
			['business_document_change_set.state', ChangeSetState, 10],
			['business_document_recurrence.holidayPolicy', RecurrenceHolidayPolicy, 16],
			['business_document_recurrence.catchUp', RecurrenceCatchUp, 8],
			['business_document_recurrence.mode', DocumentCreationMode, 12],
			['business_document_recurrence.state', DocumentRecurrenceState, 8],
			['business_document_recurrence_run.outcome', DocumentRecurrenceRunOutcome, 10],
			['business_document_bulk_item.status', BulkItemStatus, 14],
			['operation.type', BusinessDocumentOperationType, 64],
			['rule.ownerType', RuleOwnerType, 32]
		];

		for (const [column, values, width] of columns) {
			const tooLong = Object.values(values).filter((value) => value.length > width);
			expect({ column, tooLong }).toEqual({ column, tooLong: [] });
		}
	});

	it('adds the two rule owners of numbering series and recurrence skips', () => {
		expect(RuleOwnerType.DOCUMENT_SERIES).toBe('DOCUMENT_SERIES');
		expect(RuleOwnerType.DOCUMENT_RECURRENCE_SKIP).toBe('DOCUMENT_RECURRENCE_SKIP');
	});
});
