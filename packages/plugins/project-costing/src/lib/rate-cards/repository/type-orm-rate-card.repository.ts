import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { RateCard } from '../rate-card.entity';

@Injectable()
export class TypeOrmRateCardRepository extends Repository<RateCard> {
	constructor(@InjectRepository(RateCard) readonly repository: Repository<RateCard>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
