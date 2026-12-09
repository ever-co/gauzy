import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ItemAttributeTranslation } from '../item-attribute-translation.entity';

@Injectable()
export class TypeOrmItemAttributeTranslationRepository extends Repository<ItemAttributeTranslation> {
	constructor(@InjectRepository(ItemAttributeTranslation) readonly repository: Repository<ItemAttributeTranslation>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
