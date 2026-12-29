import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TimeOffLedgerEntry } from '../time-off-ledger-entry.entity';

@Injectable()
export class TypeOrmTimeOffLedgerEntryRepository extends Repository<TimeOffLedgerEntry> {
	constructor(@InjectRepository(TimeOffLedgerEntry) readonly repository: Repository<TimeOffLedgerEntry>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
