import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OfflineException } from '../offline-exception.entity';

@Injectable()
export class TypeOrmOfflineExceptionRepository extends Repository<OfflineException> {
	constructor(@InjectRepository(OfflineException) readonly repository: Repository<OfflineException>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
