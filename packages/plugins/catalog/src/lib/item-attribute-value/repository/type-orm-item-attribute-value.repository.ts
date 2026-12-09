import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ItemAttributeValue } from '../item-attribute-value.entity';

@Injectable()
export class TypeOrmItemAttributeValueRepository extends Repository<ItemAttributeValue> {
	constructor(@InjectRepository(ItemAttributeValue) readonly repository: Repository<ItemAttributeValue>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
