import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { ManufacturingOperation } from '../manufacturing-operation.entity';

export class MikroOrmManufacturingOperationRepository extends MikroOrmBaseEntityRepository<ManufacturingOperation> {}
