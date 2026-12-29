import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { TimeOffLedgerEntry } from '../time-off-ledger-entry.entity';

export class MikroOrmTimeOffLedgerEntryRepository extends MikroOrmBaseEntityRepository<TimeOffLedgerEntry> {}
