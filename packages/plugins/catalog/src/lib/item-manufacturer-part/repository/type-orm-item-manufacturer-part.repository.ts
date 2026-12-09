import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ItemManufacturerPart } from '../item-manufacturer-part.entity';

@Injectable()
export class TypeOrmItemManufacturerPartRepository extends Repository<ItemManufacturerPart> {
	constructor(@InjectRepository(ItemManufacturerPart) readonly repository: Repository<ItemManufacturerPart>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
