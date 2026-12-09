import { Injectable } from '@nestjs/common';
import { ID, ReportScheduleRunStatus } from '@gauzy/contracts';
import {
	MikroOrmBaseEntityRepository,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity
} from '@gauzy/core';

/** The MikroORM repository the entity names. */
@Injectable()
export class MikroOrmReportScheduleRunRepository extends MikroOrmBaseEntityRepository<ReportScheduleRun> {}

/** `report_schedule_run`: one period of a schedule, claimed once however often it is retried. */
@MultiORMEntity('report_schedule_run', { mikroOrmRepository: () => MikroOrmReportScheduleRunRepository })
export class ReportScheduleRun extends TenantOrganizationBaseEntity {
	@MultiORMColumn()
	scheduleId!: ID;

	@MultiORMColumn({ type: 'varchar', length: 32 })
	periodKey!: string;

	@MultiORMColumn({ type: 'varchar', length: 16, default: ReportScheduleRunStatus.RUNNING })
	status!: ReportScheduleRunStatus;

	/** JSON: the measured value of a conditional schedule. */
	@MultiORMColumn({ type: 'text', nullable: true })
	conditionValue?: string | null;

	@MultiORMColumn({ type: 'text', nullable: true })
	commentary?: string | null;

	@MultiORMColumn({ nullable: true })
	approvedByUserId?: ID;

	/** JSON: the ids of the files of the period. */
	@MultiORMColumn({ type: 'text', nullable: true })
	fileIds?: string | null;

	@MultiORMColumn({ nullable: true })
	operationId?: ID;

	@MultiORMColumn({ nullable: true })
	finishedAt?: Date;
}
