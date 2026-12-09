import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AdminWorkerHeartbeat } from '../admin-worker-heartbeat.entity';

@Injectable()
export class TypeOrmAdminWorkerHeartbeatRepository extends Repository<AdminWorkerHeartbeat> {
	constructor(@InjectRepository(AdminWorkerHeartbeat) readonly repository: Repository<AdminWorkerHeartbeat>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
