import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Brand } from '../brand.entity';

@Injectable()
export class TypeOrmBrandRepository extends Repository<Brand> {
	constructor(@InjectRepository(Brand) readonly repository: Repository<Brand>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
