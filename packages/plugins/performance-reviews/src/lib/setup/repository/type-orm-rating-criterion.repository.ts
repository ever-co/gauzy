import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { RatingCriterion } from '../rating-criterion.entity';

@Injectable()
export class TypeOrmRatingCriterionRepository extends Repository<RatingCriterion> {
	constructor(@InjectRepository(RatingCriterion) readonly repository: Repository<RatingCriterion>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
