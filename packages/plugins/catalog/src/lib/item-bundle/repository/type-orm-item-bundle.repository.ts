import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ItemBundle } from '../item-bundle.entity';

@Injectable()
export class TypeOrmItemBundleRepository extends Repository<ItemBundle> {
	constructor(@InjectRepository(ItemBundle) readonly repository: Repository<ItemBundle>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
