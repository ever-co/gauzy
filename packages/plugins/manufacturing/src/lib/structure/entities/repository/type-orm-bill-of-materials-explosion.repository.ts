import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BillOfMaterialsExplosion } from '../bill-of-materials-explosion.entity';

@Injectable()
export class TypeOrmBillOfMaterialsExplosionRepository extends Repository<BillOfMaterialsExplosion> {
	constructor(@InjectRepository(BillOfMaterialsExplosion) readonly repository: Repository<BillOfMaterialsExplosion>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
