import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ItemDefault } from '../item-default.entity';

@Injectable()
export class TypeOrmItemDefaultRepository extends Repository<ItemDefault> {
	constructor(@InjectRepository(ItemDefault) readonly repository: Repository<ItemDefault>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
