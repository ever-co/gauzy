import { BillOfMaterials } from './structure/entities/bill-of-materials.entity';
import { BillOfMaterialsDefault } from './structure/entities/bill-of-materials-default.entity';
import { BillOfMaterialsExplosion } from './structure/entities/bill-of-materials-explosion.entity';
import { BillOfMaterialsLine } from './structure/entities/bill-of-materials-line.entity';
import { BillOfMaterialsLineRule } from './structure/entities/bill-of-materials-line-rule.entity';
import { BillOfMaterialsOperation } from './structure/entities/bill-of-materials-operation.entity';
import { BillOfMaterialsOutput } from './structure/entities/bill-of-materials-output.entity';
import { BillOfMaterialsSubstitute } from './structure/entities/bill-of-materials-substitute.entity';
import { ManufacturingOperation } from './structure/entities/manufacturing-operation.entity';
import { ManufacturingOperationStep } from './structure/entities/manufacturing-operation-step.entity';
import { Routing } from './structure/entities/routing.entity';
import { RoutingOperation } from './structure/entities/routing-operation.entity';

/**
 * The entities of the plugin, a referenced one before the ones that name it: a tenant import writes their rows in
 * this order, and finds the row a reference names only when it was written before.
 */
export const MANUFACTURING_ENTITIES = [
	ManufacturingOperation,
	ManufacturingOperationStep,
	Routing,
	RoutingOperation,
	BillOfMaterials,
	BillOfMaterialsDefault,
	BillOfMaterialsOperation,
	BillOfMaterialsLine,
	BillOfMaterialsSubstitute,
	BillOfMaterialsLineRule,
	BillOfMaterialsOutput,
	BillOfMaterialsExplosion
];
