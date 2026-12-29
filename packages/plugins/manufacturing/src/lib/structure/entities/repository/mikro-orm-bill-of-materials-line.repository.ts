import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { BillOfMaterialsLine } from '../bill-of-materials-line.entity';

export class MikroOrmBillOfMaterialsLineRepository extends MikroOrmBaseEntityRepository<BillOfMaterialsLine> {}
