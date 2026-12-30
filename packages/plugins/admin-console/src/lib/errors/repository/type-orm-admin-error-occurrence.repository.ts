import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AdminErrorOccurrence } from '../admin-error-occurrence.entity';

@Injectable()
export class TypeOrmAdminErrorOccurrenceRepository extends Repository<AdminErrorOccurrence> {
	constructor(@InjectRepository(AdminErrorOccurrence) readonly repository: Repository<AdminErrorOccurrence>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
