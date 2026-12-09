import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ItemCodeAlias } from '../item-code-alias.entity';

@Injectable()
export class TypeOrmItemCodeAliasRepository extends Repository<ItemCodeAlias> {
	constructor(@InjectRepository(ItemCodeAlias) readonly repository: Repository<ItemCodeAlias>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
