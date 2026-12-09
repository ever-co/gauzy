import { Injectable } from '@nestjs/common';
import { ReportSnapshotGrain, ReportSnapshotRefresh, ReportSnapshotStatus } from '@gauzy/contracts';
import {
	MikroOrmBaseEntityRepository,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity
} from '@gauzy/core';

/** The MikroORM repository the entity names. */
@Injectable()
export class MikroOrmReportSnapshotRepository extends MikroOrmBaseEntityRepository<ReportSnapshot> {}

/** `report_snapshot`: maintained aggregates of a dataset by chosen dimensions and grain, rebuildable at any time. */
@MultiORMEntity('report_snapshot', { mikroOrmRepository: () => MikroOrmReportSnapshotRepository })
export class ReportSnapshot extends TenantOrganizationBaseEntity {
	@MultiORMColumn({ type: 'varchar', length: 96 })
	datasetKey!: string;

	@MultiORMColumn({ type: 'varchar', length: 160 })
	name!: string;

	/** JSON: the dimensions, with their grains. */
	@MultiORMColumn({ type: 'text' })
	dimensions!: string;

	@MultiORMColumn({ type: 'varchar', length: 8 })
	grain!: ReportSnapshotGrain;

	/** JSON: the measure keys. */
	@MultiORMColumn({ type: 'text' })
	measures!: string;

	@MultiORMColumn({ type: 'varchar', length: 8 })
	refresh!: ReportSnapshotRefresh;

	@MultiORMColumn({ type: 'varchar', length: 16, default: ReportSnapshotStatus.BUILDING })
	status!: ReportSnapshotStatus;

	@MultiORMColumn({ nullable: true })
	asOf?: Date;

	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	watermark?: string | null;

	@MultiORMColumn({ type: 'text', nullable: true })
	lastError?: string | null;

	@MultiORMColumn({ type: 'int', nullable: true })
	rowCount?: number | null;
}
