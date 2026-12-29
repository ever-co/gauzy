import { MikroOrmBillOfMaterialsRepository } from './structure/entities/repository/mikro-orm-bill-of-materials.repository';
import { MikroOrmBillOfMaterialsDefaultRepository } from './structure/entities/repository/mikro-orm-bill-of-materials-default.repository';
import { MikroOrmBillOfMaterialsExplosionRepository } from './structure/entities/repository/mikro-orm-bill-of-materials-explosion.repository';
import { MikroOrmBillOfMaterialsLineRepository } from './structure/entities/repository/mikro-orm-bill-of-materials-line.repository';
import { MikroOrmBillOfMaterialsLineRuleRepository } from './structure/entities/repository/mikro-orm-bill-of-materials-line-rule.repository';
import { MikroOrmBillOfMaterialsOperationRepository } from './structure/entities/repository/mikro-orm-bill-of-materials-operation.repository';
import { MikroOrmBillOfMaterialsOutputRepository } from './structure/entities/repository/mikro-orm-bill-of-materials-output.repository';
import { MikroOrmBillOfMaterialsSubstituteRepository } from './structure/entities/repository/mikro-orm-bill-of-materials-substitute.repository';
import { MikroOrmManufacturingOperationRepository } from './structure/entities/repository/mikro-orm-manufacturing-operation.repository';
import { MikroOrmManufacturingOperationStepRepository } from './structure/entities/repository/mikro-orm-manufacturing-operation-step.repository';
import { MikroOrmRoutingRepository } from './structure/entities/repository/mikro-orm-routing.repository';
import { MikroOrmRoutingOperationRepository } from './structure/entities/repository/mikro-orm-routing-operation.repository';
import { TypeOrmBillOfMaterialsRepository } from './structure/entities/repository/type-orm-bill-of-materials.repository';
import { TypeOrmBillOfMaterialsDefaultRepository } from './structure/entities/repository/type-orm-bill-of-materials-default.repository';
import { TypeOrmBillOfMaterialsExplosionRepository } from './structure/entities/repository/type-orm-bill-of-materials-explosion.repository';
import { TypeOrmBillOfMaterialsLineRepository } from './structure/entities/repository/type-orm-bill-of-materials-line.repository';
import { TypeOrmBillOfMaterialsLineRuleRepository } from './structure/entities/repository/type-orm-bill-of-materials-line-rule.repository';
import { TypeOrmBillOfMaterialsOperationRepository } from './structure/entities/repository/type-orm-bill-of-materials-operation.repository';
import { TypeOrmBillOfMaterialsOutputRepository } from './structure/entities/repository/type-orm-bill-of-materials-output.repository';
import { TypeOrmBillOfMaterialsSubstituteRepository } from './structure/entities/repository/type-orm-bill-of-materials-substitute.repository';
import { TypeOrmManufacturingOperationRepository } from './structure/entities/repository/type-orm-manufacturing-operation.repository';
import { TypeOrmManufacturingOperationStepRepository } from './structure/entities/repository/type-orm-manufacturing-operation-step.repository';
import { TypeOrmRoutingRepository } from './structure/entities/repository/type-orm-routing.repository';
import { TypeOrmRoutingOperationRepository } from './structure/entities/repository/type-orm-routing-operation.repository';

/** The TypeORM and the MikroORM repository of each entity of the plugin. */
export const MANUFACTURING_REPOSITORIES = [
	TypeOrmManufacturingOperationRepository,
	MikroOrmManufacturingOperationRepository,
	TypeOrmManufacturingOperationStepRepository,
	MikroOrmManufacturingOperationStepRepository,
	TypeOrmRoutingRepository,
	MikroOrmRoutingRepository,
	TypeOrmRoutingOperationRepository,
	MikroOrmRoutingOperationRepository,
	TypeOrmBillOfMaterialsRepository,
	MikroOrmBillOfMaterialsRepository,
	TypeOrmBillOfMaterialsDefaultRepository,
	MikroOrmBillOfMaterialsDefaultRepository,
	TypeOrmBillOfMaterialsOperationRepository,
	MikroOrmBillOfMaterialsOperationRepository,
	TypeOrmBillOfMaterialsLineRepository,
	MikroOrmBillOfMaterialsLineRepository,
	TypeOrmBillOfMaterialsSubstituteRepository,
	MikroOrmBillOfMaterialsSubstituteRepository,
	TypeOrmBillOfMaterialsLineRuleRepository,
	MikroOrmBillOfMaterialsLineRuleRepository,
	TypeOrmBillOfMaterialsOutputRepository,
	MikroOrmBillOfMaterialsOutputRepository,
	TypeOrmBillOfMaterialsExplosionRepository,
	MikroOrmBillOfMaterialsExplosionRepository
];
