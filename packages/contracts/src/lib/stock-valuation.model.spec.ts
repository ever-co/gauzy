import { CycleCountClass, ICycleCountPlan, StockCountPurpose } from './cycle-count.model';
import {
	ILandedCostCharge,
	ILandedCostPreview,
	LandedCostAllocationBasis,
	LandedCostChargeKind,
	LandedCostStatus,
	LandedCostTargetType
} from './landed-cost.model';
import { OperationStatus } from './operation.model';
import {
	IStockClosingBalance,
	IStockValueReset,
	StockClosingStatus,
	StockValueResetStatus
} from './stock-closing.model';
import {
	IStockIntegrityFinding,
	StockCorrectionKind,
	StockIntegrityCheck,
	StockIntegrityFindingStatus,
	StockIntegrityResolverType,
	StockIntegritySeverity
} from './stock-integrity.model';
import {
	IStockLookupResult,
	IStockValuationLayer,
	IStockValuationPreview,
	IStockValuationRecalculation,
	StockCorrectionCause,
	StockCostOrigin,
	StockOpeningCostSource,
	StockValuationAccountRole,
	StockValuationKeyScope,
	StockValuationLayerKind,
	StockValuationMethod,
	StockValuationOperationType,
	StockValuationPolicyScope,
	StockValuationPostingState
} from './stock-valuation.model';

const TENANT_ID = '7c1d2e30-0000-4000-8000-000000000001';
const ORGANIZATION_ID = '7c1d2e30-0000-4000-8000-000000000002';
const VARIANT_ID = '7c1d2e30-0000-4000-8000-000000000003';
const WAREHOUSE_ID = '7c1d2e30-0000-4000-8000-000000000004';
const AT = new Date('2026-11-24T09:00:00.000Z');

/** The values of a string enum. */
function valuesOf(enumeration: Record<string, string>): string[] {
	return Object.values(enumeration);
}

/** The longest value of a string enum, which the column that stores it must hold. */
function longestValue(enumeration: Record<string, string>): number {
	return Math.max(...valuesOf(enumeration).map((value) => value.length));
}

describe('stock valuation contracts', () => {
	it('names the three core operations the feature runs', () => {
		expect(valuesOf(StockValuationOperationType)).toEqual([
			'STOCK_VALUATION_RECALCULATE',
			'STOCK_CLOSING',
			'STOCK_INTEGRITY_RUN'
		]);
	});

	it.each([
		['StockValuationMethod', StockValuationMethod],
		['StockValuationKeyScope', StockValuationKeyScope],
		['StockValuationPolicyScope', StockValuationPolicyScope],
		['StockValuationLayerKind', StockValuationLayerKind],
		['StockValuationPostingState', StockValuationPostingState],
		['LandedCostStatus', LandedCostStatus],
		['LandedCostChargeKind', LandedCostChargeKind],
		['LandedCostAllocationBasis', LandedCostAllocationBasis],
		['StockClosingStatus', StockClosingStatus],
		['StockIntegrityFindingStatus', StockIntegrityFindingStatus],
		['StockCountPurpose', StockCountPurpose]
	])('stores every %s value in a column of 16 characters', (_name, enumeration) => {
		expect(longestValue(enumeration)).toBeLessThanOrEqual(16);
	});

	it('fits the wider codes in their columns: 32 for a landed cost target, 48 for a check, 8 for a severity', () => {
		expect(longestValue(LandedCostTargetType)).toBeLessThanOrEqual(32);
		expect(longestValue(StockIntegrityCheck)).toBeLessThanOrEqual(48);
		expect(longestValue(StockIntegritySeverity)).toBeLessThanOrEqual(8);
	});

	it('spells every enum value as its member name, so the stored text reads as the code', () => {
		const enumerations: Array<Record<string, string>> = [
			StockValuationMethod,
			StockValuationLayerKind,
			StockValuationPostingState,
			StockCostOrigin,
			StockCorrectionCause,
			StockOpeningCostSource,
			StockValuationAccountRole,
			StockValueResetStatus,
			StockCorrectionKind,
			StockIntegrityResolverType,
			CycleCountClass
		];
		for (const enumeration of enumerations) {
			for (const [member, value] of Object.entries(enumeration)) {
				expect(value).toBe(member);
			}
		}
	});

	it('describes an issue of 15 that consumed two receipts, with the cost explained', () => {
		const layer: IStockValuationLayer = {
			tenantId: TENANT_ID,
			organizationId: ORGANIZATION_ID,
			kind: StockValuationLayerKind.MOVEMENT,
			movementId: '7c1d2e30-0000-4000-8000-000000000010',
			keyHash: 'k1',
			movementKey: '7c1d2e30-0000-4000-8000-000000000010:k1',
			variantId: VARIANT_ID,
			warehouseId: WAREHOUSE_ID,
			occurredAt: AT,
			sequence: '3',
			quantity: '-15.000000',
			unitCost: '5.333333',
			value: '-80.00',
			currency: 'EUR',
			keyValueAfter: '30.00',
			keyUnitCostAfter: '6.000000',
			carriedForward: false,
			postingState: StockValuationPostingState.NOT_POSTED,
			explanation: {
				method: StockValuationMethod.FIFO,
				costOrigin: StockCostOrigin.CONSUMED_LAYERS,
				consumed: [
					{ inLayerId: 'l1', occurredAt: AT, quantity: '10', unitCost: '5.000000', value: '50.00' },
					{ inLayerId: 'l2', occurredAt: AT, quantity: '5', unitCost: '6.000000', value: '30.00' }
				]
			}
		};

		expect(layer.explanation?.consumed?.map((consumed) => consumed.value)).toEqual(['50.00', '30.00']);
	});

	it('answers a lookup without value or cost for a reader without the valuation view permission', () => {
		const quantitiesOnly: IStockLookupResult = {
			variantId: VARIANT_ID,
			warehouseId: WAREHOUSE_ID,
			at: AT,
			quantity: '12',
			reserved: '2',
			projected: '10'
		};

		expect(quantitiesOnly.value).toBeUndefined();
	});

	it('previews a backdated receipt as the later outflows it changes and the postings it adds', () => {
		const preview: IStockValuationPreview = {
			changedOutflows: [
				{
					layerId: 'l3',
					keyHash: 'k1',
					occurredAt: AT,
					quantity: '-5',
					valueBefore: '-30.00',
					valueAfter: '-27.50',
					difference: '2.50'
				}
			],
			totalChange: '2.50',
			currency: 'EUR',
			postings: [
				{
					rule: 'stock.issue',
					accountRole: StockValuationAccountRole.COST_OF_GOODS_SOLD,
					debit: '0.00',
					credit: '2.50',
					currency: 'EUR'
				},
				{
					rule: 'stock.issue',
					accountRole: StockValuationAccountRole.STOCK,
					debit: '2.50',
					credit: '0.00',
					currency: 'EUR'
				}
			]
		};
		const recalculation: IStockValuationRecalculation = {
			operationId: 'o1',
			keyHash: 'k1',
			variantId: VARIANT_ID,
			from: AT,
			status: OperationStatus.FAILED,
			attemptCount: 3,
			maxAttempts: 3,
			lastError: 'The key is locked by a closing'
		};

		expect(preview.postings).toHaveLength(2);
		expect(recalculation.status).toBe('FAILED');
	});

	it('describes a freight charge by weight, a closing balance, a finding and a count plan', () => {
		const charge: ILandedCostCharge = {
			landedCostId: 'lc1',
			kind: LandedCostChargeKind.FREIGHT,
			amount: '100.00',
			currency: 'EUR',
			basis: LandedCostAllocationBasis.WEIGHT,
			affectsValuation: true
		};
		const landedCostPreview: ILandedCostPreview = {
			allocations: [
				{ chargeId: 'c1', targetId: 't1', amount: '30.00' },
				{ chargeId: 'c1', targetId: 't2', amount: '70.00' }
			],
			stockValue: '100.00',
			costOfGoodsSold: '0.00',
			effects: { changedOutflows: [], totalChange: '0.00', currency: 'EUR', postings: [] }
		};
		const balance: IStockClosingBalance = {
			closingId: 'cl1',
			keyHash: 'k1',
			variantId: VARIANT_ID,
			quantity: '5',
			value: '30.00',
			unitCost: '6.000000',
			openLayers: [{ layerId: 'l2', remainingQuantity: '5', remainingValue: '30.00' }]
		};
		const finding: IStockIntegrityFinding = {
			check: StockIntegrityCheck.LEVEL_VS_LEDGER,
			severity: StockIntegritySeverity.ERROR,
			subjectKey: `${VARIANT_ID}:${WAREHOUSE_ID}`,
			expected: '12',
			actual: '11',
			difference: '-1',
			firstSeenAt: AT,
			lastSeenAt: AT,
			status: StockIntegrityFindingStatus.OPEN,
			proposal: {
				kind: StockCorrectionKind.RECONCILE,
				summary: 'Reconcile the level with its ledger',
				movementCount: 1,
				layerCount: 1,
				effects: { changedOutflows: [], totalChange: '-6.00', currency: 'EUR', postings: [] }
			}
		};
		const plan: ICycleCountPlan = {
			warehouseId: WAREHOUSE_ID,
			thresholds: { A: 80, B: 95 },
			frequencyDays: { [CycleCountClass.A]: 30, [CycleCountClass.B]: 90, [CycleCountClass.C]: 180 },
			tolerance: { [CycleCountClass.A]: 1, [CycleCountClass.B]: 2, [CycleCountClass.C]: 5 },
			blind: true,
			isActive: true
		};

		expect(charge.basis).toBe('WEIGHT');
		expect(landedCostPreview.allocations.map((allocation) => allocation.amount)).toEqual(['30.00', '70.00']);
		expect(balance.openLayers).toHaveLength(1);
		expect(finding.proposal?.kind).toBe('RECONCILE');
		expect(plan.frequencyDays.A).toBe(30);
	});

	it('names the one key a value reset applies to, apart from a key of the same lot with another serial or dimension', () => {
		const shared = { variantId: VARIANT_ID, warehouseId: WAREHOUSE_ID, lotId: 'lot-1' };
		const resetOf = (keyHash: string, serialUnitId: string, dimensionSetId: string): IStockValueReset => ({
			number: `VR-${keyHash}`,
			keyHash,
			...shared,
			serialUnitId,
			dimensionSetId,
			effectiveAt: AT,
			currentValue: '30.00',
			expectedValue: '28.00',
			status: StockValueResetStatus.DRAFT
		});
		const first = resetOf('k-serial-1', 'serial-1', 'project-a');
		const second = resetOf('k-serial-2', 'serial-2', 'project-b');

		expect([first.variantId, first.warehouseId, first.lotId]).toEqual([
			second.variantId,
			second.warehouseId,
			second.lotId
		]);
		expect([first.keyHash, first.serialUnitId, first.dimensionSetId]).not.toEqual([
			second.keyHash,
			second.serialUnitId,
			second.dimensionSetId
		]);
	});
});
