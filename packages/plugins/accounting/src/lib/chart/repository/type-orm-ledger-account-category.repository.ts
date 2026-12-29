import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LedgerAccountCategory } from '../ledger-account-category.entity';

@Injectable()
export class TypeOrmLedgerAccountCategoryRepository extends Repository<LedgerAccountCategory> {
	constructor(@InjectRepository(LedgerAccountCategory) readonly repository: Repository<LedgerAccountCategory>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
