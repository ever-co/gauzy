import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ItemCustomerCode } from '../item-customer-code.entity';

@Injectable()
export class TypeOrmItemCustomerCodeRepository extends Repository<ItemCustomerCode> {
	constructor(@InjectRepository(ItemCustomerCode) readonly repository: Repository<ItemCustomerCode>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
