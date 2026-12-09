import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ItemBundleComponent } from '../item-bundle-component.entity';

@Injectable()
export class TypeOrmItemBundleComponentRepository extends Repository<ItemBundleComponent> {
	constructor(@InjectRepository(ItemBundleComponent) readonly repository: Repository<ItemBundleComponent>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
