import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { FiscalYear } from '../fiscal-year.entity';

export class MikroOrmFiscalYearRepository extends MikroOrmBaseEntityRepository<FiscalYear> {}
