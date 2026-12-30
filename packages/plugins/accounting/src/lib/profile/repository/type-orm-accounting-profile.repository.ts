import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AccountingProfile } from '../accounting-profile.entity';

@Injectable()
export class TypeOrmAccountingProfileRepository extends Repository<AccountingProfile> {
	constructor(@InjectRepository(AccountingProfile) readonly repository: Repository<AccountingProfile>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
