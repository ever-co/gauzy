import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ItemAttributeValueTranslation } from '../item-attribute-value-translation.entity';

@Injectable()
export class TypeOrmItemAttributeValueTranslationRepository extends Repository<ItemAttributeValueTranslation> {
	constructor(
		@InjectRepository(ItemAttributeValueTranslation) readonly repository: Repository<ItemAttributeValueTranslation>
	) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
