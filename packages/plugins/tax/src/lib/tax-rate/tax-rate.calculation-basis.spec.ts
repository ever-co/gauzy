import { RequestContext, TenantAwareCrudService } from '@gauzy/core';
import { TaxAmountType, TaxDirection } from '../tax.types';
import { calculationBasisOf } from './calculation-basis';
import { TaxRateService } from './tax-rate.service';

/**
 * `tax_rate.calculationBasis` restates what `amountType` and `isCompound` say, and the migration backfills it from
 * them. Nothing reads it yet, but the calculator of T14 will, so the service keeps it in step with the two columns
 * on every write that touches them: a compound rate created after the backfill used to get `NET`, and a backfilled
 * compound rate made non-compound kept `RUNNING_TOTAL`.
 *
 * The persistence of the inherited CRUD service is stubbed; what is under test is the record the service hands it.
 */

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORG = '00000000-0000-4000-8000-000000000002';
const CATEGORY = '00000000-0000-4000-8000-000000000050';

interface IRateRow {
	id: string;
	organizationId: string;
	taxCategoryId: string;
	code: string;
	name: string;
	rate: number;
	direction: TaxDirection;
	amountType: TaxAmountType;
	isCompound: boolean;
	priority?: number;
	calculationBasis: string;
}

const stored = (overrides: Partial<IRateRow> & { id: string }): IRateRow => ({
	organizationId: ORG,
	taxCategoryId: CATEGORY,
	code: 'VAT',
	name: 'VAT',
	rate: 0.2,
	direction: TaxDirection.SALE,
	amountType: TaxAmountType.PERCENT,
	isCompound: false,
	calculationBasis: 'NET',
	...overrides
});

function serviceUnderTest(rows: IRateRow[]) {
	const service = new TaxRateService(
		{} as never,
		{} as never,
		{
			findOneByIdString: async (id: string) => (id === CATEGORY ? { id: CATEGORY, code: 'STANDARD' } : null)
		} as never,
		{ listForRate: async () => [] } as never,
		{} as never
	);

	jest.spyOn(service, 'find').mockImplementation(async () => [] as never);
	jest.spyOn(service, 'findOneByIdString').mockImplementation(
		async (id) => rows.find((row) => row.id === id) as never
	);
	const created = jest
		.spyOn(TenantAwareCrudService.prototype, 'create')
		.mockImplementation(async (entity) => entity as never);
	const updated = jest
		.spyOn(TenantAwareCrudService.prototype, 'update')
		.mockImplementation(async () => ({ affected: 1 }) as never);

	return {
		service,
		createdRecord: (): Record<string, unknown> => ({ ...created.mock.calls[0][0] }),
		updatedRecord: (): Record<string, unknown> => ({ ...updated.mock.calls[0][1] })
	};
}

describe('calculationBasisOf', () => {
	it.each<[TaxAmountType, boolean, string]>([
		[TaxAmountType.PERCENT, false, 'NET'],
		[TaxAmountType.PERCENT, true, 'RUNNING_TOTAL'],
		[TaxAmountType.FIXED, false, 'PER_UNIT'],
		[TaxAmountType.FIXED, true, 'PER_UNIT']
	])('reads %s with isCompound %s as %s, as the backfill does', (amountType, isCompound, basis) => {
		expect(calculationBasisOf(amountType, isCompound)).toBe(basis);
	});

	it('reads absent columns as their defaults, a percentage that does not compound', () => {
		expect(calculationBasisOf(undefined, undefined)).toBe('NET');
		expect(calculationBasisOf(null, null)).toBe('NET');
	});
});

describe('TaxRateService — calculationBasis follows amountType and isCompound', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
	});

	afterEach(() => jest.restoreAllMocks());

	const newRate = {
		taxCategoryId: CATEGORY,
		code: 'QST',
		name: 'QST',
		rate: 0.09975
	};

	it('creates a compound rate on the running total', async () => {
		const { service, createdRecord } = serviceUnderTest([]);

		await service.create({ ...newRate, isCompound: true, priority: 20 } as never);

		expect(createdRecord().calculationBasis).toBe('RUNNING_TOTAL');
	});

	it('creates a fixed-amount rate per unit', async () => {
		const { service, createdRecord } = serviceUnderTest([]);

		await service.create({ ...newRate, amountType: TaxAmountType.FIXED } as never);

		expect(createdRecord().calculationBasis).toBe('PER_UNIT');
	});

	it('creates a rate that states neither column on the net', async () => {
		const { service, createdRecord } = serviceUnderTest([]);

		await service.create(newRate as never);

		expect(createdRecord().calculationBasis).toBe('NET');
	});

	it('derives the basis over one a caller states, since no route accepts a basis yet', async () => {
		const { service, createdRecord } = serviceUnderTest([]);

		await service.create({ ...newRate, isCompound: true, priority: 20, calculationBasis: 'NET' } as never);

		expect(createdRecord().calculationBasis).toBe('RUNNING_TOTAL');
	});

	it('moves a compound rate made non-compound back to the net', async () => {
		const { service, updatedRecord } = serviceUnderTest([
			stored({ id: 'qst', isCompound: true, priority: 20, calculationBasis: 'RUNNING_TOTAL' })
		]);

		await service.update('qst', { isCompound: false } as never);

		expect(updatedRecord()).toEqual({ isCompound: false, calculationBasis: 'NET' });
	});

	it('takes the stored amount type when only isCompound is written', async () => {
		const { service, updatedRecord } = serviceUnderTest([
			stored({
				id: 'levy',
				amountType: TaxAmountType.FIXED,
				isCompound: true,
				priority: 20,
				calculationBasis: 'PER_UNIT'
			})
		]);

		await service.update('levy', { isCompound: false } as never);

		expect(updatedRecord().calculationBasis).toBe('PER_UNIT');
	});

	it('takes the stored isCompound when only the amount type is written', async () => {
		const { service, updatedRecord } = serviceUnderTest([
			stored({ id: 'qst', isCompound: true, priority: 20, calculationBasis: 'NET' })
		]);

		await service.update('qst', { amountType: TaxAmountType.PERCENT } as never);

		expect(updatedRecord().calculationBasis).toBe('RUNNING_TOTAL');
	});

	it('leaves the basis alone on an update that writes neither column', async () => {
		const { service, updatedRecord } = serviceUnderTest([
			stored({ id: 'qst', isCompound: true, priority: 20, calculationBasis: 'RUNNING_TOTAL' })
		]);

		await service.update('qst', { name: 'Québec sales tax' } as never);

		expect(updatedRecord()).toEqual({ name: 'Québec sales tax' });
	});
});
