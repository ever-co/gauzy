import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ItemTranslationDraft } from '../item-translation-draft.entity';

@Injectable()
export class TypeOrmItemTranslationDraftRepository extends Repository<ItemTranslationDraft> {
	constructor(@InjectRepository(ItemTranslationDraft) readonly repository: Repository<ItemTranslationDraft>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
