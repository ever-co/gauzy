import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ReviewTemplatePosition } from '../review-template-position.entity';

@Injectable()
export class TypeOrmReviewTemplatePositionRepository extends Repository<ReviewTemplatePosition> {
	constructor(@InjectRepository(ReviewTemplatePosition) readonly repository: Repository<ReviewTemplatePosition>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
