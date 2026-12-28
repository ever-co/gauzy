import { CreateValuationLayerTables1791000086100 } from './1791000086100-CreateValuationLayerTables';
import { CreateLandedCostTables1791000086110 } from './1791000086110-CreateLandedCostTables';
import { CreateStockClosingTables1791000086120 } from './1791000086120-CreateStockClosingTables';
import { CreateStockIntegrityAndCountPlanTables1791000086130 } from './1791000086130-CreateStockIntegrityAndCountPlanTables';
import { SeedInventoryValuationFeature1791000086190 } from './1791000086190-SeedInventoryValuationFeature';

/** The plugin's migration set, in the order the platform runs it. */
export const INVENTORY_VALUATION_MIGRATIONS = [
	CreateValuationLayerTables1791000086100,
	CreateLandedCostTables1791000086110,
	CreateStockClosingTables1791000086120,
	CreateStockIntegrityAndCountPlanTables1791000086130,
	SeedInventoryValuationFeature1791000086190
];
