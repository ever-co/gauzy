import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ItemCompleteness } from '../item-completeness.entity';

@Injectable()
export class TypeOrmItemCompletenessRepository extends Repository<ItemCompleteness> {
	constructor(@InjectRepository(ItemCompleteness) readonly repository: Repository<ItemCompleteness>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
