import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Manufacturer } from '../manufacturer.entity';

@Injectable()
export class TypeOrmManufacturerRepository extends Repository<Manufacturer> {
	constructor(@InjectRepository(Manufacturer) readonly repository: Repository<Manufacturer>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
