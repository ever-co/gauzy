import { Injectable } from '@nestjs/common';
import { ID, ReportExportFormat, ReportRunMode, ReportRunOutcome, ReportRunSource } from '@gauzy/contracts';
import {
	MikroOrmBaseEntityRepository,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity
} from '@gauzy/core';

/** The MikroORM repository the entity names. */
@Injectable()
export class MikroOrmReportRunRepository extends MikroOrmBaseEntityRepository<ReportRun> {}

/**
 * `report_run`: one entry of the run log, for every run, export, print, drill and delivery. A background run's live
 * status is its core operation's; `outcome` stays empty until the run ends.
 */
@MultiORMEntity('report_run', { mikroOrmRepository: () => MikroOrmReportRunRepository })
export class ReportRun extends TenantOrganizationBaseEntity {
	@MultiORMColumn({ type: 'varchar', length: 96 })
	definitionKey!: string;

	@MultiORMColumn({ type: 'int', nullable: true })
	definitionVersion?: number | null;

	@MultiORMColumn({ type: 'varchar', length: 96 })
	datasetKey!: string;

	@MultiORMColumn({ type: 'varchar', length: 16 })
	mode!: ReportRunMode;

	@MultiORMColumn({ type: 'varchar', length: 16 })
	source!: ReportRunSource;

	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	outcome?: ReportRunOutcome | null;

	/** JSON: the prompt values of the run. */
	@MultiORMColumn({ type: 'text', nullable: true })
	prompts?: string | null;

	/** JSON: the column keys the reader got. */
	@MultiORMColumn({ type: 'text', nullable: true })
	columns?: string | null;

	@MultiORMColumn({ type: 'varchar', length: 64 })
	accessHash!: string;

	@MultiORMColumn({ nullable: true })
	operationId?: ID;

	@MultiORMColumn({ type: 'int', nullable: true })
	partitions?: number | null;

	@MultiORMColumn({ type: 'int', nullable: true })
	rowCount?: number | null;

	@MultiORMColumn({ type: 'int', nullable: true })
	durationMs?: number | null;

	@MultiORMColumn({ nullable: true })
	resultFileId?: ID;

	@MultiORMColumn({ type: 'varchar', length: 8, nullable: true })
	resultFormat?: ReportExportFormat | null;

	@MultiORMColumn({ nullable: true })
	expiresAt?: Date;

	@MultiORMColumn({ type: 'text', nullable: true })
	error?: string | null;

	@MultiORMColumn()
	requestedByUserId!: ID;
}
