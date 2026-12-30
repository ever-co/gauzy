import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LedgerAccountDesignation } from '../ledger-account-designation.entity';

@Injectable()
export class TypeOrmLedgerAccountDesignationRepository extends Repository<LedgerAccountDesignation> {
	constructor(@InjectRepository(LedgerAccountDesignation) readonly repository: Repository<LedgerAccountDesignation>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
