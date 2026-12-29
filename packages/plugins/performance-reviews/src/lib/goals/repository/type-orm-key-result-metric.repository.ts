import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { KeyResultMetric } from '../key-result-metric.entity';

@Injectable()
export class TypeOrmKeyResultMetricRepository extends Repository<KeyResultMetric> {
	constructor(@InjectRepository(KeyResultMetric) readonly repository: Repository<KeyResultMetric>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
