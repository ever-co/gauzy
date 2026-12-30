import { ApprovalPolicyTypesStringEnum } from './approval-policy.model';
import * as structures from './manufacturing-structure.model';

/**
 * The stored values of the manufacturing structures. A value is written to a row, a request or an event as it is here,
 * so renaming or removing one breaks what is stored: a change of this table has to be meant.
 */
const VALUES: Record<string, string[]> = {
	BillOfMaterialsStatus: ['DRAFT', 'RELEASED', 'RETIRED'],
	StructureRateBasis: ['VALUATION', 'LAST_PURCHASE', 'PRICE_LIST'],
	StructureRateSource: ['VALUATION', 'COST_PRICE', 'LAST_PURCHASE', 'PRICE_LIST', 'SUB_STRUCTURE'],
	StructureIssueMode: ['WORK_ORDER', 'OPERATION'],
	StructureConsumptionBasis: ['STRUCTURE', 'ISSUED'],
	StructureMaterialSource: ['ISSUED_TO_ORDER', 'ISSUED_PER_CARD', 'CONSUME_AT_SOURCE', 'BACKFLUSH_FROM_WIP'],
	StructureRunBasis: ['UNIT', 'BATCH'],
	StructureLineRuleMode: ['SAME_VALUE', 'VALUE_MAP'],
	StructureOutputKind: ['CO_PRODUCT', 'BY_PRODUCT', 'SCRAP', 'EXTRA'],
	StructureOutputValuation: ['ITEM_RATE', 'STATED', 'COMPONENT_SHARE'],
	StructureChangeRequestStatus: ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'RELEASED', 'CANCELLED'],
	StructureChangeAction: ['RELEASE', 'REPLACE', 'RETIRE'],
	ProductDesignStatus: ['DRAFT', 'CONFIRMED', 'BUILDING', 'BUILT', 'FAILED', 'REPLACED', 'CANCELLED'],
	ProductDesignFileFormat: ['DELIMITED', 'SPREADSHEET', 'STEP', 'GLTF'],
	ProductDesignNodeKind: ['ASSEMBLY', 'PART'],
	ProductDesignNodeOutcome: ['CREATED', 'LINKED', 'FAILED'],
	StructureRuleState: ['PASSED', 'WARNING', 'FAILED'],
	StructureRuleFix: ['MERGE_DUPLICATES', 'ADD_BALANCE_LINE', 'PICK_ROUTING'],
	StructureRefusalCode: [
		'STRUCTURE_CYCLE',
		'STRUCTURE_COMPONENT_REFUSED',
		'STRUCTURE_PERCENT_TOTAL',
		'STRUCTURE_SECONDARY_COST',
		'STRUCTURE_RELEASED_READ_ONLY',
		'STRUCTURE_IN_USE',
		'STRUCTURE_EFFECTIVE_OVERLAP',
		'STRUCTURE_TEMPLATE_NOT_USABLE',
		'STRUCTURE_ITEM_IS_KIT',
		'DESIGN_LOCKED',
		'DESIGN_REPLACED'
	],
	StructureComparisonChange: ['ADDED', 'REMOVED', 'CHANGED'],
	StructureComparisonSection: ['COMPONENT', 'SUBSTITUTE', 'OPERATION', 'OUTPUT', 'COST'],
	StructureUseKind: [
		'COMPONENT',
		'YIELDED',
		'SECONDARY_OUTPUT',
		'SUBSTITUTE',
		'BUNDLE',
		'KIT',
		'SUBCONTRACT_SERVICE',
		'TEMPLATE',
		'VARIANT'
	],
	StructureImpactKind: ['WORK_ORDER', 'PRODUCTION_PLAN', 'SUBCONTRACT_SERVICE', 'SALES_LINE'],
	ManufacturingStructureOperationType: [
		'MANUFACTURING_COST_REFRESH',
		'MANUFACTURING_STRUCTURE_REPLACE',
		'MANUFACTURING_DESIGN_BUILD'
	]
};

describe('the enumerations of manufacturing structures', () => {
	const exported = Object.entries(structures as Record<string, Record<string, string>>);

	it('are each written down here with their stored values', () => {
		const actual = Object.fromEntries(exported.map(([name, values]) => [name, Object.values(values)]));

		expect(actual).toEqual(VALUES);
	});

	it('store every value under its own name', () => {
		const renamed = exported.flatMap(([name, values]) =>
			Object.entries(values)
				.filter(([key, value]) => key !== value)
				.map(([key]) => `${name}.${key}`)
		);

		expect(renamed).toEqual([]);
	});
});

describe('the types of an approval policy', () => {
	it('gain the structure change, and keep every value they had', () => {
		expect(ApprovalPolicyTypesStringEnum).toEqual({
			TIME_OFF: 'TIME_OFF',
			EQUIPMENT_SHARING: 'EQUIPMENT_SHARING',
			BUSINESS_TRIP: 'BUSINESS_TRIP',
			PURCHASE_ORDER: 'PURCHASE_ORDER',
			SALES_ORDER: 'SALES_ORDER',
			STRUCTURE_CHANGE: 'STRUCTURE_CHANGE'
		});
	});
});
