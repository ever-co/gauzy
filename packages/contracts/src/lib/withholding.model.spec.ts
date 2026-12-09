import {
	IWithholdingCategory,
	IWithholdingCertificate,
	IWithholdingEntry,
	IWithholdingRemittance,
	IWithholdingStatement,
	RoundingMode
} from '../index';

const CATEGORY: IWithholdingCategory = {
	code: 'ACME-SERVICES',
	name: 'Services from suppliers',
	side: 'PURCHASE',
	basis: 'NET',
	moment: 'BILL',
	yearBasis: 'CALENDAR',
	thresholdCumulative: '30000.00',
	thresholdCurrency: 'EUR',
	thresholdMode: 'EXCESS_ONLY',
	roundingRule: RoundingMode.HALF_UP
};

const ENTRY: IWithholdingEntry = {
	side: CATEGORY.side,
	documentType: 'supplier_bill',
	documentId: 'bill-1',
	documentVersion: 1,
	taxLineKey: '*',
	partyType: 'VENDOR',
	partyId: 'vendor-acme',
	categoryId: 'category-1',
	baseAmount: '3000.00',
	rate: '0.100000',
	amount: '300.00',
	currency: 'EUR',
	organizationCurrency: 'EUR',
	organizationBaseAmount: '3000.00',
	organizationAmount: '300.00',
	thresholdBasis: 'CUMULATIVE',
	yearToDateBase: '33000.00',
	taxYear: 2026,
	state: 'IN_BALANCE',
	isAdjustment: false,
	adjustsKey: '*'
};

describe('withholding contracts', () => {
	it('defines a category with only the required members', () => {
		// @ts-expect-error a category is withheld on a bill, a payment or the document's own tax line
		const onOrder: IWithholdingCategory = { ...CATEGORY, moment: 'ORDER' };

		expect(CATEGORY.thresholdMode).toBe('EXCESS_ONLY');
		expect(onOrder.code).toBe('ACME-SERVICES');
	});

	it('keeps the excess over a yearly threshold as one entry, and corrects it by an adjusting entry', () => {
		const adjustment: IWithholdingEntry = {
			...ENTRY,
			amount: '-50.00',
			isAdjustment: true,
			adjustsEntryId: 'entry-1',
			adjustsKey: 'entry-1',
			reason: 'Certificate received late'
		};
		// @ts-expect-error an entry's state is one the withholding service records
		const unknownState: IWithholdingEntry = { ...ENTRY, state: 'OPEN' };

		expect([ENTRY.amount, adjustment.amount]).toEqual(['300.00', '-50.00']);
		expect(unknownState.taxYear).toBe(2026);
	});

	it('applies a certificate to a party, never to the organization itself', () => {
		const certificate: IWithholdingCertificate = {
			partyType: 'VENDOR',
			partyId: 'vendor-acme',
			categoryId: 'category-1',
			number: 'C-2026-001',
			rate: '0.050000',
			validFrom: '2026-01-01',
			limitAmount: '10000.00',
			limitCurrency: 'EUR',
			consumedAmount: '0.00'
		};
		// @ts-expect-error the organization is never the party of its own withholding
		const ownCertificate: IWithholdingCertificate = { ...certificate, partyType: 'ORGANIZATION' };

		expect(certificate.limitAmount).toBe('10000.00');
		expect(ownCertificate.number).toBe('C-2026-001');
	});

	it('remits open entries with the credits of reversed ones and issues a statement', () => {
		const remittance: IWithholdingRemittance = {
			number: 'WR-0001',
			authorityVendorId: 'vendor-authority',
			periodStart: '2026-10-01',
			periodEnd: '2026-10-31',
			status: 'DRAFT',
			totalAmount: '300.00',
			creditsApplied: '50.00',
			currency: 'EUR'
		};
		const statement: IWithholdingStatement = {
			number: 'WS-2026-0001',
			partyType: 'VENDOR',
			partyId: 'vendor-acme',
			kind: 'ANNUAL',
			periodStart: '2026-01-01',
			periodEnd: '2026-12-31',
			totalBase: '3000.00',
			totalWithheld: '300.00'
		};

		expect(remittance.creditsApplied).toBe('50.00');
		expect(statement.kind).toBe('ANNUAL');
	});
});
