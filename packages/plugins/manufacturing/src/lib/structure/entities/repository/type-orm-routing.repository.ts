import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Routing } from '../routing.entity';

@Injectable()
export class TypeOrmRoutingRepository extends Repository<Routing> {
	constructor(@InjectRepository(Routing) readonly repository: Repository<Routing>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
