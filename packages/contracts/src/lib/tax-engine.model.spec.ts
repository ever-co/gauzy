import {
	IDocumentTaxStage,
	ILedgerTaxAmounts,
	ITaxAccountMapping,
	ITaxDeterminationTrace,
	ITaxDocument,
	ITaxDocumentBreakdown,
	ITaxItemOverride,
	ITaxPeriod,
	ITaxRegisterEntry,
	ITaxRegistration,
	ITaxRegistrationVerifier,
	ITaxReturnLayouts,
	ITaxSimulation,
	RuleOperator,
	RuleOwnerType,
	RuleScope,
	RuleValueType,
	TaxCalculationBasisEnum,
	TaxCostTreatmentEnum,
	TaxLineOwnerType,
	TaxModeEnum,
	TaxPointBasisEnum,
	TaxRegimeKindEnum,
	TaxZeroKindEnum
} from '../index';

/** The totals input of a document engine of its own, so the spec proves the stage carries the engine's type through. */
interface AcmeTotalsInput {
	readonly lineNets: string[];
}

/** A transaction of its own, so the spec proves the stage hands the engine's transaction back. */
interface AcmeTransaction {
	readonly transactionId: string;
}

const INVOICE: ITaxDocument = {
	documentType: 'invoice',
	documentId: 'invoice-1',
	organizationId: 'organization-1',
	mode: TaxModeEnum.DETERMINED,
	direction: 'SALE',
	priceIncludesTax: false,
	roundTotal: false,
	isOutOfDate: false,
	calculationVersion: 1
};

function breakdownOf(document: ITaxDocument, taxAmount: string): ITaxDocumentBreakdown {
	return {
		document,
		lines: [],
		summary: [],
		currency: 'EUR',
		baseAmount: '100.00',
		taxAmount,
		withheldAmount: '0.00'
	};
}

describe('tax engine document contract', () => {
	it('keeps the tax state of a document with only the required members', () => {
		const purchase: ITaxDocument = {
			...INVOICE,
			documentType: 'supplier_bill',
			direction: 'PURCHASE',
			taxRegimeId: 'regime-1',
			regimeSource: 'RULE',
			addressBasisUsed: 'BILLING',
			taxPointDate: '2026-11-29',
			statedTaxTotal: '19.00'
		};
		// @ts-expect-error a document is taxed on the sale or the purchase side, never both
		const both: ITaxDocument = { ...INVOICE, direction: 'BOTH' };
		const { mode, ...withoutMode } = INVOICE;
		// @ts-expect-error a document keeps the mode it was created with
		const documentWithoutMode: ITaxDocument = withoutMode;

		expect([purchase.direction, both.direction, mode, documentWithoutMode.documentType]).toEqual([
			'PURCHASE',
			'BOTH',
			'DETERMINED',
			'invoice'
		]);
	});

	it('passes the engine input and transaction through the tax stage and answers the breakdown', async () => {
		const seen: string[] = [];
		const stage: IDocumentTaxStage<AcmeTotalsInput, AcmeTransaction> = {
			calculate: async (document, input, transaction) => {
				seen.push(`${transaction.transactionId}:${input.lineNets.join('+')}`);
				return breakdownOf(document, '19.00');
			},
			validate: async () => [
				{
					code: 'TAX_RATE_MISSING',
					ownerType: TaxLineOwnerType.INVOICE_LINE,
					ownerId: 'line-2',
					message: 'No rate'
				}
			],
			breakdown: async () => null
		};

		const breakdown = await stage.calculate(INVOICE, { lineNets: ['60.00', '40.00'] }, { transactionId: 'tx-42' });
		const refusals = await stage.validate(INVOICE, { transactionId: 'tx-42' });

		expect(seen).toEqual(['tx-42:60.00+40.00']);
		expect(breakdown.taxAmount).toBe('19.00');
		expect(refusals.map((refusal) => refusal.code)).toEqual(['TAX_RATE_MISSING']);
		expect(await stage.breakdown({ documentType: 'invoice', documentId: 'invoice-1' })).toBeNull();
	});

	it('explains a line with the rule sets it evaluated', () => {
		const trace: ITaxDeterminationTrace = {
			ownerType: TaxLineOwnerType.INVOICE_LINE,
			ownerId: 'line-1',
			taxLineId: 'tax-line-1',
			regimeSource: 'RULE',
			categorySource: 'ITEM_OVERRIDE',
			rules: [
				{
					ownerType: RuleOwnerType.TAX_REGIME,
					ownerId: 'regime-1',
					matched: true,
					matchedRules: ['rule-1'],
					failedRules: [],
					unresolvedAttributes: [],
					coercionFailures: []
				}
			],
			zeroKind: TaxZeroKindEnum.BUYER_ACCOUNTED,
			isManual: false,
			notices: []
		};
		// @ts-expect-error the category sources are the ones the determination walks
		const unknownSource: ITaxDeterminationTrace = { ...trace, categorySource: 'GUESS' };

		expect(trace.rules[0].ownerType).toBe('TAX_REGIME');
		expect(unknownSource.ownerId).toBe('line-1');
	});

	it('keeps the conditions of an item override as rule rows', () => {
		const override: ITaxItemOverride = {
			targetType: 'PRODUCT_CATEGORY',
			targetId: 'category-books',
			priority: 10,
			action: 'RATE',
			taxRateId: 'rate-reduced',
			conditions: [
				{
					ownerType: RuleOwnerType.TAX_ITEM_OVERRIDE,
					ownerId: 'override-1',
					scope: RuleScope.SHIPPING,
					attribute: 'destination.countryCode',
					operator: RuleOperator.EQ,
					value: 'DE',
					valueType: RuleValueType.STRING,
					isNegated: false,
					groupIndex: 0,
					priority: 0
				}
			]
		};

		expect(override.conditions?.[0].ownerType).toBe('TAX_ITEM_OVERRIDE');
	});
});

describe('tax engine ledger, registration and register contracts', () => {
	it('answers the ledger the tax amounts per account and role', async () => {
		const mapping: ITaxAccountMapping = {
			level: 'RATE',
			taxRateId: 'rate-19',
			role: 'COLLECTED',
			ledgerAccountId: 'account-4400'
		};
		const ledger: ILedgerTaxAmounts = {
			amounts: async () => [
				{
					role: mapping.role,
					ledgerAccountId: mapping.ledgerAccountId,
					amount: '19.00',
					currency: 'EUR',
					organizationAmount: '19.00'
				}
			]
		};

		const amounts = await ledger.amounts('invoice', 'invoice-1');

		expect(amounts).toHaveLength(1);
		expect(amounts[0].role).toBe('COLLECTED');
	});

	it('hands a verifier the number, its country and its scheme only', async () => {
		const registration: ITaxRegistration = {
			ownerType: 'CONTACT',
			ownerId: 'contact-acme',
			countryCode: 'DE',
			scheme: 'VAT',
			number: 'DE 123 456 789',
			normalizedNumber: 'DE123456789',
			isPrimary: true
		};
		const verifier: ITaxRegistrationVerifier = {
			key: 'acme-register',
			supports: (countryCode, scheme) => countryCode === 'DE' && scheme === 'VAT',
			verify: async () => ({ status: 'UNAVAILABLE' })
		};
		const unverified: ITaxRegistrationVerifier = {
			...verifier,
			// @ts-expect-error a verifier answers what the register said, never that it did not ask
			verify: async () => ({ status: 'UNVERIFIED' })
		};

		const answer = await verifier.verify({
			countryCode: registration.countryCode,
			scheme: registration.scheme,
			number: registration.normalizedNumber
		});

		expect(verifier.supports('DE', 'VAT')).toBe(true);
		expect(answer.status).toBe('UNAVAILABLE');
		expect(unverified.key).toBe('acme-register');
	});

	it('records a late register entry with its original period', () => {
		const entry: ITaxRegisterEntry = {
			documentType: 'invoice',
			documentId: 'invoice-1',
			documentVersion: 1,
			ownerType: TaxLineOwnerType.INVOICE_LINE,
			ownerId: 'line-1',
			taxLineId: 'tax-line-1',
			partyType: 'CONTACT',
			partyId: 'contact-acme',
			direction: 'SALE',
			rate: '0.190000',
			baseAmount: '100.00',
			taxAmount: '19.00',
			currency: 'EUR',
			organizationCurrency: 'EUR',
			organizationBaseAmount: '100.00',
			organizationTaxAmount: '19.00',
			exchangeRate: '1.0000000000',
			taxPointDate: '2026-09-30',
			taxPeriodId: 'period-2026-q4',
			originalTaxPeriodId: 'period-2026-q3',
			isLate: true,
			isReversal: false,
			isManual: false,
			reportableAmount: '19.00'
		};
		// @ts-expect-error the organization is never the party of its own register entry
		const ownParty: ITaxRegisterEntry = { ...entry, partyType: 'ORGANIZATION' };

		expect(entry.originalTaxPeriodId).toBe('period-2026-q3');
		expect(ownParty.isLate).toBe(true);
	});

	it('evaluates a return layout for a period and simulates a change', async () => {
		const period: ITaxPeriod = {
			calendarId: 'calendar-1',
			startDate: '2026-10-01',
			endDate: '2026-12-31',
			dueDate: '2027-01-10',
			status: 'PREPARED'
		};
		const layouts: ITaxReturnLayouts = {
			list: async () => [{ id: 'layout-1', code: 'ACME-RETURN', name: 'Acme return' }],
			evaluate: async () => [{ code: '81', label: 'Sales at 19 %', value: '100.00', drillDownKey: 'box-81' }],
			registerPackLayouts: async () => ['layout-1']
		};
		const simulation: ITaxSimulation = {
			name: 'Rate rise on 1 January',
			change: { rate: '0.200000' },
			horizonDays: 90
		};

		const boxes = await layouts.evaluate('layout-1', period);

		expect(boxes[0].drillDownKey).toBe('box-81');
		expect(simulation.horizonDays).toBe(90);
	});
});

describe('tax engine enums', () => {
	it('keeps every stored value', () => {
		expect(Object.values(TaxModeEnum)).toEqual(['MANUAL', 'DETERMINED']);
		expect(Object.values(TaxCalculationBasisEnum)).toEqual([
			'NET',
			'RUNNING_TOTAL',
			'PRIOR_TAX',
			'PER_UNIT',
			'LUMP_SUM'
		]);
		expect(Object.values(TaxCostTreatmentEnum)).toEqual(['PAYABLE', 'COST_ONLY', 'PAYABLE_AND_COST']);
		expect(Object.values(TaxZeroKindEnum)).toEqual(['ZERO_RATED', 'EXEMPT', 'OUT_OF_SCOPE', 'BUYER_ACCOUNTED']);
		expect(Object.values(TaxRegimeKindEnum)).toEqual(['STANDARD', 'BUYER_ACCOUNTED', 'DESTINATION']);
		expect(Object.values(TaxPointBasisEnum)).toEqual(['DOCUMENT_DATE', 'DELIVERY_DATE', 'PAYMENT_DATE']);
	});

	it('keeps the tax line owners carts, orders and returns write today, and adds the document owners after them', () => {
		expect(Object.values(TaxLineOwnerType)).toEqual([
			'CART_LINE',
			'CART_SHIPPING',
			'ORDER_LINE',
			'ORDER_SHIPPING',
			'RETURN_LINE',
			'INVOICE_LINE',
			'DOCUMENT_CHARGE',
			'PURCHASE_ORDER_LINE',
			'SALE_LINE',
			'EXPENSE_LINE',
			'JOURNAL_LINE'
		]);
	});

	it('adds the two rule owners of regime determination and item overrides', () => {
		expect(RuleOwnerType.TAX_REGIME).toBe('TAX_REGIME');
		expect(RuleOwnerType.TAX_ITEM_OVERRIDE).toBe('TAX_ITEM_OVERRIDE');
	});

	it('gives every value a column of the plan can hold', () => {
		const columns: Array<[string, Record<string, string>, number]> = [
			['tax_document.mode', TaxModeEnum, 16],
			['tax_rate.calculationBasis', TaxCalculationBasisEnum, 24],
			['tax_rate.costTreatment', TaxCostTreatmentEnum, 24],
			['tax_rate.zeroKind', TaxZeroKindEnum, 24],
			['tax_line.zeroKind', TaxZeroKindEnum, 24],
			['tax_regime.kind', TaxRegimeKindEnum, 24],
			['tax_regime.taxPointBasis', TaxPointBasisEnum, 16],
			['rule.ownerType', RuleOwnerType, 32]
		];

		for (const [column, values, width] of columns) {
			const tooLong = Object.values(values).filter((value) => value.length > width);
			expect({ column, tooLong }).toEqual({ column, tooLong: [] });
		}
	});

	it('fits every tax line owner in the owner column as the tax engine widens it', () => {
		// `AddTaxEngineColumns` (T8) widens `tax_line.ownerType` from `varchar(16)` to `varchar(24)`, so that
		// `PURCHASE_ORDER_LINE` (19 characters) fits.
		const tooLong = Object.values(TaxLineOwnerType).filter((value) => value.length > 24);

		expect(tooLong).toEqual([]);
	});

	it('names the defaults the plan gives the new columns', () => {
		const defaults = [
			TaxModeEnum.MANUAL,
			TaxCalculationBasisEnum.NET,
			TaxCostTreatmentEnum.PAYABLE,
			TaxRegimeKindEnum.STANDARD,
			TaxPointBasisEnum.DOCUMENT_DATE
		];

		expect(defaults).toEqual(['MANUAL', 'NET', 'PAYABLE', 'STANDARD', 'DOCUMENT_DATE']);
	});
});
