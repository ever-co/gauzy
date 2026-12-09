import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ItemAttribute } from '../item-attribute.entity';

@Injectable()
export class TypeOrmItemAttributeRepository extends Repository<ItemAttribute> {
	constructor(@InjectRepository(ItemAttribute) readonly repository: Repository<ItemAttribute>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
