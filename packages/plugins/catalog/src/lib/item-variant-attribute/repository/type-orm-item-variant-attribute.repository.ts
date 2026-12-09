import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ItemVariantAttribute } from '../item-variant-attribute.entity';

@Injectable()
export class TypeOrmItemVariantAttributeRepository extends Repository<ItemVariantAttribute> {
	constructor(@InjectRepository(ItemVariantAttribute) readonly repository: Repository<ItemVariantAttribute>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
