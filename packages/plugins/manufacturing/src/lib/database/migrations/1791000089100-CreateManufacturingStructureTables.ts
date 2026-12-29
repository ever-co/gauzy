import { MigrationInterface, QueryRunner } from 'typeorm';
import { startManufacturingMigration } from '../manufacturing-migration-start';
import {
	AMOUNT,
	asciiVarchar,
	createTablesIfMissing,
	DATE,
	dropTables,
	flag,
	IManufacturingColumn,
	IManufacturingTable,
	INTEGER,
	numberDefault,
	optional,
	PERCENT,
	RATE,
	TEXT,
	textDefault,
	TIMESTAMP,
	UUID,
	varchar
} from '../manufacturing-tables';

/** The columns of an operation's times, on a routing and on a structure alike. */
const OPERATION_TIMING: readonly IManufacturingColumn[] = [
	{ name: 'setupMinutes', type: AMOUNT, default: numberDefault(0) },
	{ name: 'runMinutes', type: AMOUNT, default: numberDefault(0) },
	{ name: 'batchSize', type: AMOUNT, default: numberDefault(1) },
	{ name: 'runBasis', type: varchar(8), default: textDefault('UNIT') },
	flag('isFixedTime')
];

export const MANUFACTURING_OPERATION_TABLE: IManufacturingTable = {
	name: 'manufacturing_operation',
	columns: [
		{ name: 'code', type: varchar(64) },
		{ name: 'name', type: varchar(255) },
		optional('defaultWorkCentreId', UUID),
		optional('defaultWorkCentreGroupId', UUID),
		optional('description', TEXT),
		optional('instructions', TEXT),
		optional('instructionFileIds', TEXT),
		flag('isCorrective'),
		optional('inspectionTemplateId', UUID),
		optional('cardBatchSize', AMOUNT),
		{ name: 'totalMinutes', type: AMOUNT, default: numberDefault(0) }
	],
	liveUniques: [{ name: 'UQ_manufacturing_operation_organization_code', columns: ['organizationId', 'code'] }]
};

export const MANUFACTURING_OPERATION_STEP_TABLE: IManufacturingTable = {
	name: 'manufacturing_operation_step',
	columns: [
		{ name: 'operationId', type: UUID },
		{ name: 'name', type: varchar(255) },
		{ name: 'minutes', type: AMOUNT, default: numberDefault(0) },
		{ name: 'position', type: INTEGER, default: numberDefault(0) }
	],
	indexes: [{ name: 'IDX_manufacturing_operation_step_operation_position', columns: ['operationId', 'position'] }],
	foreignKeys: [
		{
			name: 'FK_manufacturing_operation_step_operation',
			column: 'operationId',
			references: 'manufacturing_operation',
			onDelete: 'CASCADE'
		}
	]
};

export const ROUTING_TABLE: IManufacturingTable = {
	name: 'routing',
	columns: [
		{ name: 'code', type: varchar(64) },
		{ name: 'name', type: varchar(255) },
		optional('description', TEXT),
		{ name: 'lockVersion', type: INTEGER, default: numberDefault(1) }
	],
	liveUniques: [{ name: 'UQ_routing_organization_code', columns: ['organizationId', 'code'] }]
};

export const ROUTING_OPERATION_TABLE: IManufacturingTable = {
	name: 'routing_operation',
	columns: [
		{ name: 'routingId', type: UUID },
		{ name: 'operationId', type: UUID },
		{ name: 'sequence', type: INTEGER },
		optional('workCentreId', UUID),
		optional('workCentreGroupId', UUID),
		...OPERATION_TIMING,
		{ name: 'position', type: INTEGER, default: numberDefault(0) }
	],
	indexes: [
		{ name: 'IDX_routing_operation_routing_position', columns: ['routingId', 'position'] },
		{ name: 'IDX_routing_operation_operation', columns: ['operationId'] }
	],
	foreignKeys: [
		{ name: 'FK_routing_operation_routing', column: 'routingId', references: 'routing', onDelete: 'CASCADE' },
		{
			name: 'FK_routing_operation_operation',
			column: 'operationId',
			references: 'manufacturing_operation',
			onDelete: 'RESTRICT'
		}
	]
};

/**
 * `changeRequestId` names a row of `structure_change_request`, a table of a later migration of the plugin, which adds
 * the foreign key with it.
 */
export const BILL_OF_MATERIALS_TABLE: IManufacturingTable = {
	name: 'bill_of_materials',
	columns: [
		{ name: 'number', type: varchar(64) },
		{ name: 'productId', type: UUID },
		optional('variantId', UUID),
		flag('isTemplate'),
		{ name: 'version', type: INTEGER, default: numberDefault(1) },
		{ name: 'status', type: varchar(12), default: textDefault('DRAFT') },
		optional('effectiveFrom', DATE),
		optional('effectiveUntil', DATE),
		{ name: 'quantity', type: AMOUNT },
		optional('unitId', UUID),
		{ name: 'stockQuantity', type: AMOUNT },
		{ name: 'currency', type: varchar(3) },
		{ name: 'rateBasis', type: varchar(16), default: textDefault('VALUATION') },
		optional('priceListId', UUID),
		flag('withOperations'),
		optional('routingId', UUID),
		optional('flatOperatingCost', AMOUNT),
		{ name: 'issueMode', type: varchar(12), default: textDefault('WORK_ORDER') },
		optional('consumptionBasis', varchar(12)),
		flag('isPhantom'),
		flag('usesStepOutputs'),
		flag('isPercentFormula'),
		optional('processLossPercent', PERCENT),
		optional('processLossQuantity', AMOUNT),
		flag('inspectionRequired'),
		optional('inspectionTemplateId', UUID),
		optional('defaultSourceWarehouseId', UUID),
		optional('defaultTargetWarehouseId', UUID),
		optional('projectId', UUID),
		optional('description', TEXT),
		flag('isPublished'),
		optional('publicImageId', UUID),
		optional('publicDescription', TEXT),
		flag('publicShowComponents'),
		flag('publicShowOperations'),
		optional('componentCost', AMOUNT),
		optional('operatingCost', AMOUNT),
		optional('secondaryCredit', AMOUNT),
		optional('totalCost', AMOUNT),
		optional('unitCost', AMOUNT),
		optional('orgTotalCost', AMOUNT),
		optional('orgUnitCost', AMOUNT),
		optional('costRate', RATE),
		optional('costedAt', TIMESTAMP),
		optional('costBasisFacts', TEXT),
		flag('costStale', true),
		optional('previousVersionId', UUID),
		optional('changeRequestId', UUID),
		optional('designId', UUID),
		optional('explosionHash', varchar(64)),
		{ name: 'lockVersion', type: INTEGER, default: numberDefault(1) }
	],
	indexes: [
		{
			name: 'IDX_bill_of_materials_organization_variant_status_from',
			columns: ['organizationId', 'variantId', 'status', 'effectiveFrom']
		},
		{ name: 'IDX_bill_of_materials_routing', columns: ['routingId'] },
		{ name: 'IDX_bill_of_materials_previous_version', columns: ['previousVersionId'] }
	],
	liveUniques: [
		{ name: 'UQ_bill_of_materials_organization_number', columns: ['organizationId', 'number'] },
		{
			name: 'UQ_bill_of_materials_organization_variant_version',
			columns: ['organizationId', 'variantId', 'version']
		}
	],
	foreignKeys: [
		{ name: 'FK_bill_of_materials_routing', column: 'routingId', references: 'routing', onDelete: 'SET NULL' },
		{
			name: 'FK_bill_of_materials_previous_version',
			column: 'previousVersionId',
			references: 'bill_of_materials',
			onDelete: 'SET NULL'
		}
	]
};

/** One row per variant, deleted or not: a release locks it, so two releases of one variant take turns. */
export const BILL_OF_MATERIALS_DEFAULT_TABLE: IManufacturingTable = {
	name: 'bill_of_materials_default',
	columns: [
		{ name: 'variantId', type: UUID },
		{ name: 'billOfMaterialsId', type: UUID },
		optional('effectiveFrom', DATE),
		optional('setById', UUID)
	],
	indexes: [
		{
			name: 'UQ_bill_of_materials_default_organization_variant',
			columns: ['organizationId', 'variantId'],
			unique: true
		},
		{ name: 'IDX_bill_of_materials_default_structure', columns: ['billOfMaterialsId'] }
	],
	foreignKeys: [
		{
			name: 'FK_bill_of_materials_default_structure',
			column: 'billOfMaterialsId',
			references: 'bill_of_materials',
			onDelete: 'RESTRICT'
		}
	]
};

export const BILL_OF_MATERIALS_OPERATION_TABLE: IManufacturingTable = {
	name: 'bill_of_materials_operation',
	columns: [
		{ name: 'billOfMaterialsId', type: UUID },
		{ name: 'sequence', type: INTEGER },
		{ name: 'position', type: INTEGER, default: numberDefault(0) },
		{ name: 'operationId', type: UUID },
		optional('workCentreId', UUID),
		optional('workCentreGroupId', UUID),
		...OPERATION_TIMING,
		optional('hourlyRate', RATE),
		optional('labourRate', RATE),
		optional('machineRate', RATE),
		optional('overheadRate', RATE),
		optional('cost', AMOUNT),
		optional('materialSource', varchar(20)),
		optional('wipWarehouseId', UUID),
		optional('outputWarehouseId', UUID),
		optional('sourceWarehouseId', UUID),
		flag('isSubcontracted'),
		flag('inspectionRequired'),
		optional('inspectionTemplateId', UUID),
		optional('cardBatchSize', AMOUNT),
		optional('stepOutputVariantId', UUID),
		optional('stepOutputQuantity', AMOUNT),
		optional('stepOutputStructureId', UUID),
		optional('stepMaterialStructureId', UUID),
		flag('isFinalStep'),
		optional('weightPerPiece', AMOUNT)
	],
	indexes: [
		{ name: 'IDX_bill_of_materials_operation_structure_position', columns: ['billOfMaterialsId', 'position'] },
		{ name: 'IDX_bill_of_materials_operation_operation', columns: ['operationId'] },
		{ name: 'IDX_bill_of_materials_operation_step_output_structure', columns: ['stepOutputStructureId'] },
		{ name: 'IDX_bill_of_materials_operation_step_material_structure', columns: ['stepMaterialStructureId'] }
	],
	foreignKeys: [
		{
			name: 'FK_bill_of_materials_operation_structure',
			column: 'billOfMaterialsId',
			references: 'bill_of_materials',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_bill_of_materials_operation_operation',
			column: 'operationId',
			references: 'manufacturing_operation',
			onDelete: 'RESTRICT'
		},
		{
			name: 'FK_bill_of_materials_operation_step_output_structure',
			column: 'stepOutputStructureId',
			references: 'bill_of_materials',
			onDelete: 'SET NULL'
		},
		{
			name: 'FK_bill_of_materials_operation_step_material_structure',
			column: 'stepMaterialStructureId',
			references: 'bill_of_materials',
			onDelete: 'SET NULL'
		}
	]
};

export const BILL_OF_MATERIALS_LINE_TABLE: IManufacturingTable = {
	name: 'bill_of_materials_line',
	columns: [
		{ name: 'billOfMaterialsId', type: UUID },
		{ name: 'position', type: INTEGER, default: numberDefault(0) },
		{ name: 'variantId', type: UUID },
		{ name: 'quantity', type: AMOUNT },
		{ name: 'stockQuantity', type: AMOUNT },
		optional('unitId', UUID),
		optional('percent', PERCENT),
		flag('isBalance'),
		optional('sourceWarehouseId', UUID),
		optional('subStructureId', UUID),
		flag('keepAsStocked'),
		flag('isCustomerSupplied'),
		flag('isSubcontractorSupplied'),
		flag('isNotIssued'),
		flag('allowsSubstitutes'),
		optional('structureOperationId', UUID),
		optional('rate', RATE),
		optional('amount', AMOUNT),
		optional('orgAmount', AMOUNT),
		optional('rateSource', varchar(16)),
		optional('note', TEXT)
	],
	indexes: [
		{ name: 'IDX_bill_of_materials_line_structure_position', columns: ['billOfMaterialsId', 'position'] },
		{ name: 'IDX_bill_of_materials_line_variant', columns: ['variantId'] },
		{ name: 'IDX_bill_of_materials_line_sub_structure', columns: ['subStructureId'] },
		{ name: 'IDX_bill_of_materials_line_structure_operation', columns: ['structureOperationId'] }
	],
	foreignKeys: [
		{
			name: 'FK_bill_of_materials_line_structure',
			column: 'billOfMaterialsId',
			references: 'bill_of_materials',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_bill_of_materials_line_sub_structure',
			column: 'subStructureId',
			references: 'bill_of_materials',
			onDelete: 'SET NULL'
		},
		{
			name: 'FK_bill_of_materials_line_structure_operation',
			column: 'structureOperationId',
			references: 'bill_of_materials_operation',
			onDelete: 'SET NULL'
		}
	]
};

export const BILL_OF_MATERIALS_SUBSTITUTE_TABLE: IManufacturingTable = {
	name: 'bill_of_materials_substitute',
	columns: [
		{ name: 'lineId', type: UUID },
		{ name: 'variantId', type: UUID },
		{ name: 'ratio', type: RATE, default: numberDefault(1) },
		{ name: 'priority', type: INTEGER, default: numberDefault(0) }
	],
	indexes: [
		{ name: 'UQ_bill_of_materials_substitute_line_variant', columns: ['lineId', 'variantId'], unique: true },
		{ name: 'IDX_bill_of_materials_substitute_variant', columns: ['variantId'] }
	],
	foreignKeys: [
		{
			name: 'FK_bill_of_materials_substitute_line',
			column: 'lineId',
			references: 'bill_of_materials_line',
			onDelete: 'CASCADE'
		}
	]
};

export const BILL_OF_MATERIALS_LINE_RULE_TABLE: IManufacturingTable = {
	name: 'bill_of_materials_line_rule',
	columns: [
		{ name: 'lineId', type: UUID },
		{ name: 'attributeId', type: UUID },
		{ name: 'mode', type: varchar(12), default: textDefault('SAME_VALUE') },
		optional('valueMap', TEXT)
	],
	indexes: [
		{ name: 'UQ_bill_of_materials_line_rule_line_attribute', columns: ['lineId', 'attributeId'], unique: true }
	],
	foreignKeys: [
		{
			name: 'FK_bill_of_materials_line_rule_line',
			column: 'lineId',
			references: 'bill_of_materials_line',
			onDelete: 'CASCADE'
		}
	]
};

export const BILL_OF_MATERIALS_OUTPUT_TABLE: IManufacturingTable = {
	name: 'bill_of_materials_output',
	columns: [
		{ name: 'billOfMaterialsId', type: UUID },
		{ name: 'kind', type: varchar(12) },
		{ name: 'variantId', type: UUID },
		{ name: 'quantity', type: AMOUNT },
		optional('unitId', UUID),
		{ name: 'processLossPercent', type: PERCENT, default: numberDefault(0) },
		{ name: 'valuation', type: varchar(16), default: textDefault('ITEM_RATE') },
		optional('statedCost', AMOUNT),
		optional('sharePercent', PERCENT),
		optional('cost', AMOUNT),
		optional('structureOperationId', UUID)
	],
	indexes: [
		{
			name: 'UQ_bill_of_materials_output_structure_variant_kind',
			columns: ['billOfMaterialsId', 'variantId', 'kind'],
			unique: true
		},
		{ name: 'IDX_bill_of_materials_output_variant', columns: ['variantId'] },
		{ name: 'IDX_bill_of_materials_output_structure_operation', columns: ['structureOperationId'] }
	],
	foreignKeys: [
		{
			name: 'FK_bill_of_materials_output_structure',
			column: 'billOfMaterialsId',
			references: 'bill_of_materials',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_bill_of_materials_output_structure_operation',
			column: 'structureOperationId',
			references: 'bill_of_materials_operation',
			onDelete: 'SET NULL'
		}
	]
};

/**
 * `sourceLineId` and `fromStructureId` carry no foreign key: the rows of a parent are recomputed after the structures
 * below it change, and hold the ids they were computed from until then.
 */
export const BILL_OF_MATERIALS_EXPLOSION_TABLE: IManufacturingTable = {
	name: 'bill_of_materials_explosion',
	columns: [
		{ name: 'billOfMaterialsId', type: UUID },
		{ name: 'path', type: asciiVarchar(1024) },
		{ name: 'level', type: INTEGER },
		{ name: 'variantId', type: UUID },
		{ name: 'sourceLineId', type: UUID },
		{ name: 'fromStructureId', type: UUID },
		{ name: 'quantityPerUnit', type: AMOUNT },
		{ name: 'quantity', type: AMOUNT },
		optional('unitId', UUID),
		flag('keepAsStocked'),
		flag('viaPhantom'),
		flag('isLeaf'),
		optional('rate', RATE),
		optional('amount', AMOUNT)
	],
	indexes: [
		{
			name: 'UQ_bill_of_materials_explosion_structure_path',
			columns: ['billOfMaterialsId', 'path'],
			unique: true
		},
		{ name: 'IDX_bill_of_materials_explosion_organization_variant', columns: ['organizationId', 'variantId'] },
		{ name: 'IDX_bill_of_materials_explosion_from_structure', columns: ['fromStructureId'] }
	],
	foreignKeys: [
		{
			name: 'FK_bill_of_materials_explosion_structure',
			column: 'billOfMaterialsId',
			references: 'bill_of_materials',
			onDelete: 'CASCADE'
		}
	]
};

/** The tables in creation order: a table after the ones it names. */
export const MANUFACTURING_STRUCTURE_TABLES: readonly IManufacturingTable[] = [
	MANUFACTURING_OPERATION_TABLE,
	MANUFACTURING_OPERATION_STEP_TABLE,
	ROUTING_TABLE,
	ROUTING_OPERATION_TABLE,
	BILL_OF_MATERIALS_TABLE,
	BILL_OF_MATERIALS_DEFAULT_TABLE,
	BILL_OF_MATERIALS_OPERATION_TABLE,
	BILL_OF_MATERIALS_LINE_TABLE,
	BILL_OF_MATERIALS_SUBSTITUTE_TABLE,
	BILL_OF_MATERIALS_LINE_RULE_TABLE,
	BILL_OF_MATERIALS_OUTPUT_TABLE,
	BILL_OF_MATERIALS_EXPLOSION_TABLE
];

/**
 * The tables of the manufacturing structures: operations with their steps, routings, and bills of materials with their
 * default, operations, lines, substitutes, line rules, secondary outputs and explosion. New tables only: no existing
 * table changes and nothing is copied into them.
 */
export class CreateManufacturingStructureTables1791000089100 implements MigrationInterface {
	name = 'CreateManufacturingStructureTables1791000089100';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await startManufacturingMigration(queryRunner);
		await createTablesIfMissing(queryRunner, MANUFACTURING_STRUCTURE_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startManufacturingMigration(queryRunner);
		await dropTables(queryRunner, MANUFACTURING_STRUCTURE_TABLES);
	}
}
