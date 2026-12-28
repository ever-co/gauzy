import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ProjectSalesOrderLink } from '../project-sales-order-link.entity';

@Injectable()
export class TypeOrmProjectSalesOrderLinkRepository extends Repository<ProjectSalesOrderLink> {
	constructor(@InjectRepository(ProjectSalesOrderLink) readonly repository: Repository<ProjectSalesOrderLink>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
