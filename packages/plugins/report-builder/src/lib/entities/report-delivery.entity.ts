import { Injectable } from '@nestjs/common';
import { ID, ReportDeliveryChannel, ReportDeliveryRecipientKind, ReportDeliveryStatus } from '@gauzy/contracts';
import {
	MikroOrmBaseEntityRepository,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity
} from '@gauzy/core';

/** The MikroORM repository the entity names. */
@Injectable()
export class MikroOrmReportDeliveryRepository extends MikroOrmBaseEntityRepository<ReportDelivery> {}

/**
 * `report_delivery`: the outcome of one recipient on one channel for one period of a schedule; retries and
 * preferences belong to the inbox delivery and the email transport it points at.
 */
@MultiORMEntity('report_delivery', { mikroOrmRepository: () => MikroOrmReportDeliveryRepository })
export class ReportDelivery extends TenantOrganizationBaseEntity {
	@MultiORMColumn()
	scheduleRunId!: ID;

	@MultiORMColumn({ type: 'varchar', length: 8 })
	recipientKind!: ReportDeliveryRecipientKind;

	/** A user id, or an email address. */
	@MultiORMColumn({ type: 'varchar', length: 320 })
	recipientKey!: string;

	@MultiORMColumn({ type: 'varchar', length: 8 })
	channel!: ReportDeliveryChannel;

	@MultiORMColumn({ type: 'varchar', length: 8 })
	status!: ReportDeliveryStatus;

	@MultiORMColumn({ type: 'text', nullable: true })
	reason?: string | null;

	@MultiORMColumn({ nullable: true })
	inboxItemId?: ID;

	@MultiORMColumn({ nullable: true })
	emailSentId?: ID;

	@MultiORMColumn({ nullable: true })
	sentAt?: Date;
}
