import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { BillOfMaterials } from '../bill-of-materials.entity';

export class MikroOrmBillOfMaterialsRepository extends MikroOrmBaseEntityRepository<BillOfMaterials> {}
