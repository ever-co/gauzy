import { Injectable } from '@nestjs/common';
import { IsNull } from 'typeorm';
import { IAdminWorkerHeartbeat } from '@gauzy/contracts';
import { CrudService } from '@gauzy/core';
import { AdminWorkerHeartbeat } from './admin-worker-heartbeat.entity';
import { MikroOrmAdminWorkerHeartbeatRepository } from './repository/mikro-orm-admin-worker-heartbeat.repository';
import { TypeOrmAdminWorkerHeartbeatRepository } from './repository/type-orm-admin-worker-heartbeat.repository';

/** What one report of a process states. */
export type IAdminWorkerHeartbeatReport = Pick<
	IAdminWorkerHeartbeat,
	'nodeId' | 'processKind' | 'release' | 'startedAt' | 'lastSeenAt' | 'jobs' | 'queues' | 'plugins'
>;

/**
 * Each process's latest report, one row per process: a report rewrites the row of the process that sends it.
 *
 * Only the process a row names writes it, one report at a time, so a report needs no guard against another writer.
 * The rows are the installation's: no tenant, no organization, read only through the operator's routes.
 */
@Injectable()
export class AdminWorkerHeartbeatService extends CrudService<AdminWorkerHeartbeat> {
	constructor(
		readonly typeOrmAdminWorkerHeartbeatRepository: TypeOrmAdminWorkerHeartbeatRepository,
		readonly mikroOrmAdminWorkerHeartbeatRepository: MikroOrmAdminWorkerHeartbeatRepository
	) {
		super(typeOrmAdminWorkerHeartbeatRepository, mikroOrmAdminWorkerHeartbeatRepository);
	}

	/**
	 * Writes a process's report over its previous one, or as its first.
	 *
	 * @param report What the process states about itself now.
	 */
	async report(report: IAdminWorkerHeartbeatReport): Promise<void> {
		const [stored] = await this.find({ where: { nodeId: report.nodeId, tenantId: IsNull() }, take: 1 });
		if (stored) {
			await this.update({ id: stored.id }, report);
			return;
		}
		await this.create({ ...report, tenantId: null, organizationId: null });
	}

	/** Every process's latest report, the most recent first. */
	async listReports(): Promise<AdminWorkerHeartbeat[]> {
		return this.find({ where: { tenantId: IsNull() }, order: { lastSeenAt: 'DESC' } });
	}
}
