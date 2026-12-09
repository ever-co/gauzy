import { Injectable } from '@nestjs/common';
import { ID, ReportScheduleCommentary, ReportScheduleDeliveryMode, ReportScheduleStatus } from '@gauzy/contracts';
import {
	MikroOrmBaseEntityRepository,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity
} from '@gauzy/core';

/** The MikroORM repository the entity names. */
@Injectable()
export class MikroOrmReportScheduleRepository extends MikroOrmBaseEntityRepository<ReportSchedule> {}

/** `report_schedule`: when and to whom a pack of definitions goes. */
@MultiORMEntity('report_schedule', { mikroOrmRepository: () => MikroOrmReportScheduleRepository })
export class ReportSchedule extends TenantOrganizationBaseEntity {
	@MultiORMColumn({ type: 'varchar', length: 160 })
	name!: string;

	@MultiORMColumn()
	ownerUserId!: ID;

	/** JSON: the definitions of the pack, with their prompts and formats. */
	@MultiORMColumn({ type: 'text' })
	items!: string;

	/** JSON: the recurrence rule and the time of day. */
	@MultiORMColumn({ type: 'text' })
	recurrence!: string;

	@MultiORMColumn({ type: 'varchar', length: 64 })
	timeZone!: string;

	@MultiORMColumn({ nullable: true })
	nextRunAt?: Date;

	@MultiORMColumn({ nullable: true })
	lastRunAt?: Date;

	/** JSON: the users, teams, roles and outside addresses. */
	@MultiORMColumn({ type: 'text' })
	recipients!: string;

	@MultiORMColumn({ type: 'varchar', length: 16, default: ReportScheduleDeliveryMode.PER_RECIPIENT })
	deliveryMode!: ReportScheduleDeliveryMode;

	@MultiORMColumn({ type: 'boolean', default: false })
	skipWhenEmpty!: boolean;

	@MultiORMColumn({ type: 'int', nullable: true })
	rowLimit?: number | null;

	@MultiORMColumn({ type: 'text', nullable: true })
	introduction?: string | null;

	@MultiORMColumn({ type: 'varchar', length: 8, default: ReportScheduleCommentary.OFF })
	commentary!: ReportScheduleCommentary;

	@MultiORMColumn({ type: 'varchar', length: 8, default: ReportScheduleStatus.ACTIVE })
	status!: ReportScheduleStatus;

	@MultiORMColumn({ type: 'int', default: 0 })
	consecutiveFailures!: number;

	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	pausedReason?: string | null;
}
