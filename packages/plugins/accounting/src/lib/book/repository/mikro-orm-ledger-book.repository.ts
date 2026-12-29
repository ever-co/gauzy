import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { LedgerBook } from '../ledger-book.entity';

export class MikroOrmLedgerBookRepository extends MikroOrmBaseEntityRepository<LedgerBook> {}
