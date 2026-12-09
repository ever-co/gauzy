import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BrandTranslation } from '../brand-translation.entity';

@Injectable()
export class TypeOrmBrandTranslationRepository extends Repository<BrandTranslation> {
	constructor(@InjectRepository(BrandTranslation) readonly repository: Repository<BrandTranslation>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
