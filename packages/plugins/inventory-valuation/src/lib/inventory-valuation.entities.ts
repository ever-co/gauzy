import { CycleCountClassAssignment } from './cycle-count/cycle-count-class.entity';
import { CycleCountPlan } from './cycle-count/cycle-count-plan.entity';
import { LandedCostAllocation } from './landed-cost/landed-cost-allocation.entity';
import { LandedCostCharge } from './landed-cost/landed-cost-charge.entity';
import { LandedCostDocument } from './landed-cost/landed-cost-document.entity';
import { LandedCostTarget } from './landed-cost/landed-cost-target.entity';
import { StockClosingBalance } from './stock-closing/stock-closing-balance.entity';
import { StockClosing } from './stock-closing/stock-closing.entity';
import { StockIntegrityFinding } from './stock-integrity/stock-integrity-finding.entity';
import { StockLayerConsumption } from './stock-layer-consumption/stock-layer-consumption.entity';
import { StockLayerRemaining } from './stock-layer-remaining/stock-layer-remaining.entity';
import { StockStandardCost } from './stock-standard-cost/stock-standard-cost.entity';
import { StockValuationKey } from './stock-valuation-key/stock-valuation-key.entity';
import { StockValuationLayer } from './stock-valuation-layer/stock-valuation-layer.entity';
import { StockValuationPolicy } from './stock-valuation-policy/stock-valuation-policy.entity';
import { StockValueReset } from './stock-value-reset/stock-value-reset.entity';

/** Every entity this plugin owns, a table after the tables it references. */
export const INVENTORY_VALUATION_ENTITIES = [
	StockValuationPolicy,
	StockStandardCost,
	StockValuationKey,
	StockValuationLayer,
	StockLayerConsumption,
	StockLayerRemaining,
	LandedCostDocument,
	LandedCostTarget,
	LandedCostCharge,
	LandedCostAllocation,
	StockClosing,
	StockClosingBalance,
	StockValueReset,
	StockIntegrityFinding,
	CycleCountPlan,
	CycleCountClassAssignment
];
