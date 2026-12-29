import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OrganizationBranch } from '../entities/organization-branch.entity';

@Injectable()
export class TypeOrmOrganizationBranchRepository extends Repository<OrganizationBranch> {
	constructor(@InjectRepository(OrganizationBranch) readonly repository: Repository<OrganizationBranch>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
