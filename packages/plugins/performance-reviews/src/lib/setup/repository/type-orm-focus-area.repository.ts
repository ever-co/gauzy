import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { FocusArea } from '../focus-area.entity';

@Injectable()
export class TypeOrmFocusAreaRepository extends Repository<FocusArea> {
	constructor(@InjectRepository(FocusArea) readonly repository: Repository<FocusArea>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
