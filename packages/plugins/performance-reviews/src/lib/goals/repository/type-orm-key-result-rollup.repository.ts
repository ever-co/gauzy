import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { KeyResultRollup } from '../key-result-rollup.entity';

@Injectable()
export class TypeOrmKeyResultRollupRepository extends Repository<KeyResultRollup> {
	constructor(@InjectRepository(KeyResultRollup) readonly repository: Repository<KeyResultRollup>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
