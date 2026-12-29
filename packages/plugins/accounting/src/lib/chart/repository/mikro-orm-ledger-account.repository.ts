import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { LedgerAccount } from '../ledger-account.entity';

export class MikroOrmLedgerAccountRepository extends MikroOrmBaseEntityRepository<LedgerAccount> {}
