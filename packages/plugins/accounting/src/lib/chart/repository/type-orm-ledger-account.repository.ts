import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LedgerAccount } from '../ledger-account.entity';

@Injectable()
export class TypeOrmLedgerAccountRepository extends Repository<LedgerAccount> {
	constructor(@InjectRepository(LedgerAccount) readonly repository: Repository<LedgerAccount>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
