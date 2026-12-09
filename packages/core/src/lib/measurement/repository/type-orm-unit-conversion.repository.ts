import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UnitConversion } from '../unit-conversion.entity';

@Injectable()
export class TypeOrmUnitConversionRepository extends Repository<UnitConversion> {
	constructor(@InjectRepository(UnitConversion) readonly repository: Repository<UnitConversion>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
