import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ReviewTemplate } from '../review-template.entity';

@Injectable()
export class TypeOrmReviewTemplateRepository extends Repository<ReviewTemplate> {
	constructor(@InjectRepository(ReviewTemplate) readonly repository: Repository<ReviewTemplate>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
