import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MikroOrmCycleCountClassAssignmentRepository } from './cycle-count/repository/mikro-orm-cycle-count-class.repository';
import { MikroOrmCycleCountPlanRepository } from './cycle-count/repository/mikro-orm-cycle-count-plan.repository';
import { TypeOrmCycleCountClassAssignmentRepository } from './cycle-count/repository/type-orm-cycle-count-class.repository';
import { TypeOrmCycleCountPlanRepository } from './cycle-count/repository/type-orm-cycle-count-plan.repository';
import { INVENTORY_VALUATION_ENTITIES } from './inventory-valuation.entities';
import { MikroOrmLandedCostAllocationRepository } from './landed-cost/repository/mikro-orm-landed-cost-allocation.repository';
import { MikroOrmLandedCostChargeRepository } from './landed-cost/repository/mikro-orm-landed-cost-charge.repository';
import { MikroOrmLandedCostDocumentRepository } from './landed-cost/repository/mikro-orm-landed-cost-document.repository';
import { MikroOrmLandedCostTargetRepository } from './landed-cost/repository/mikro-orm-landed-cost-target.repository';
import { TypeOrmLandedCostAllocationRepository } from './landed-cost/repository/type-orm-landed-cost-allocation.repository';
import { TypeOrmLandedCostChargeRepository } from './landed-cost/repository/type-orm-landed-cost-charge.repository';
import { TypeOrmLandedCostDocumentRepository } from './landed-cost/repository/type-orm-landed-cost-document.repository';
import { TypeOrmLandedCostTargetRepository } from './landed-cost/repository/type-orm-landed-cost-target.repository';
import { MikroOrmStockClosingBalanceRepository } from './stock-closing/repository/mikro-orm-stock-closing-balance.repository';
import { MikroOrmStockClosingRepository } from './stock-closing/repository/mikro-orm-stock-closing.repository';
import { TypeOrmStockClosingBalanceRepository } from './stock-closing/repository/type-orm-stock-closing-balance.repository';
import { TypeOrmStockClosingRepository } from './stock-closing/repository/type-orm-stock-closing.repository';
import { MikroOrmStockIntegrityFindingRepository } from './stock-integrity/repository/mikro-orm-stock-integrity-finding.repository';
import { TypeOrmStockIntegrityFindingRepository } from './stock-integrity/repository/type-orm-stock-integrity-finding.repository';
import { MikroOrmStockLayerConsumptionRepository } from './stock-layer-consumption/repository/mikro-orm-stock-layer-consumption.repository';
import { TypeOrmStockLayerConsumptionRepository } from './stock-layer-consumption/repository/type-orm-stock-layer-consumption.repository';
import { MikroOrmStockLayerRemainingRepository } from './stock-layer-remaining/repository/mikro-orm-stock-layer-remaining.repository';
import { TypeOrmStockLayerRemainingRepository } from './stock-layer-remaining/repository/type-orm-stock-layer-remaining.repository';
import { MikroOrmStockStandardCostRepository } from './stock-standard-cost/repository/mikro-orm-stock-standard-cost.repository';
import { TypeOrmStockStandardCostRepository } from './stock-standard-cost/repository/type-orm-stock-standard-cost.repository';
import { MikroOrmStockValuationKeyRepository } from './stock-valuation-key/repository/mikro-orm-stock-valuation-key.repository';
import { TypeOrmStockValuationKeyRepository } from './stock-valuation-key/repository/type-orm-stock-valuation-key.repository';
import { MikroOrmStockValuationLayerRepository } from './stock-valuation-layer/repository/mikro-orm-stock-valuation-layer.repository';
import { TypeOrmStockValuationLayerRepository } from './stock-valuation-layer/repository/type-orm-stock-valuation-layer.repository';
import { MikroOrmStockValuationPolicyRepository } from './stock-valuation-policy/repository/mikro-orm-stock-valuation-policy.repository';
import { TypeOrmStockValuationPolicyRepository } from './stock-valuation-policy/repository/type-orm-stock-valuation-policy.repository';
import { MikroOrmStockValueResetRepository } from './stock-value-reset/repository/mikro-orm-stock-value-reset.repository';
import { TypeOrmStockValueResetRepository } from './stock-value-reset/repository/type-orm-stock-value-reset.repository';

/** Both ORMs' repository of every entity, so the same module boots under either. */
export const INVENTORY_VALUATION_REPOSITORIES = [
	TypeOrmStockValuationPolicyRepository,
	MikroOrmStockValuationPolicyRepository,
	TypeOrmStockStandardCostRepository,
	MikroOrmStockStandardCostRepository,
	TypeOrmStockValuationKeyRepository,
	MikroOrmStockValuationKeyRepository,
	TypeOrmStockValuationLayerRepository,
	MikroOrmStockValuationLayerRepository,
	TypeOrmStockLayerConsumptionRepository,
	MikroOrmStockLayerConsumptionRepository,
	TypeOrmStockLayerRemainingRepository,
	MikroOrmStockLayerRemainingRepository,
	TypeOrmLandedCostDocumentRepository,
	MikroOrmLandedCostDocumentRepository,
	TypeOrmLandedCostTargetRepository,
	MikroOrmLandedCostTargetRepository,
	TypeOrmLandedCostChargeRepository,
	MikroOrmLandedCostChargeRepository,
	TypeOrmLandedCostAllocationRepository,
	MikroOrmLandedCostAllocationRepository,
	TypeOrmStockClosingRepository,
	MikroOrmStockClosingRepository,
	TypeOrmStockClosingBalanceRepository,
	MikroOrmStockClosingBalanceRepository,
	TypeOrmStockValueResetRepository,
	MikroOrmStockValueResetRepository,
	TypeOrmStockIntegrityFindingRepository,
	MikroOrmStockIntegrityFindingRepository,
	TypeOrmCycleCountPlanRepository,
	MikroOrmCycleCountPlanRepository,
	TypeOrmCycleCountClassAssignmentRepository,
	MikroOrmCycleCountClassAssignmentRepository
];

/**
 * The stock valuation feature's Nest wiring. Every controller it registers carries
 * `@FeatureFlag(FEATURE_INVENTORY_VALUATION)` with the `FeatureFlagGuard`, and every port it binds into the
 * inventory plugin answers as unbound for a tenant with the feature off.
 */
@Module({
	imports: [
		TypeOrmModule.forFeature(INVENTORY_VALUATION_ENTITIES),
		MikroOrmModule.forFeature(INVENTORY_VALUATION_ENTITIES)
	],
	providers: [...INVENTORY_VALUATION_REPOSITORIES]
})
export class InventoryValuationModule {}
