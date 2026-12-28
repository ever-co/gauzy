import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { LedgerAccountCategory } from '../ledger-account-category.entity';

export class MikroOrmLedgerAccountCategoryRepository extends MikroOrmBaseEntityRepository<LedgerAccountCategory> {}
