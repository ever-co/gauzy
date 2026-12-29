import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { FiscalPeriod } from '../fiscal-period.entity';

export class MikroOrmFiscalPeriodRepository extends MikroOrmBaseEntityRepository<FiscalPeriod> {}
