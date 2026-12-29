import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { RatingScale } from '../rating-scale.entity';

@Injectable()
export class TypeOrmRatingScaleRepository extends Repository<RatingScale> {
	constructor(@InjectRepository(RatingScale) readonly repository: Repository<RatingScale>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
