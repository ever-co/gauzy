import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ChartTemplate } from '../chart-template.entity';

@Injectable()
export class TypeOrmChartTemplateRepository extends Repository<ChartTemplate> {
	constructor(@InjectRepository(ChartTemplate) readonly repository: Repository<ChartTemplate>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
