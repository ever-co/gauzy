import { ID, IRecognitionEntry, RecognitionSourceEnum } from '@gauzy/contracts';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, TenantOrganizationBaseEntity } from '@gauzy/core';

/**
 * `recognition_entry`: one recognition between colleagues, or by an automation flow, and the points it moves in a
 * month. Its table comes with the reminders'; nothing writes it until recognitions can be given.
 */
@ColumnIndex('IDX_recognition_entry_receiver_created', ['tenantId', 'receiverEmployeeId', 'createdAt'])
@ColumnIndex('IDX_recognition_entry_giver_period', ['giverEmployeeId', 'period'])
@ColumnIndex('IDX_recognition_entry_organization_period', ['organizationId', 'period'])
@MultiORMEntity('recognition_entry')
export class RecognitionEntry extends TenantOrganizationBaseEntity implements IRecognitionEntry {
	@MultiORMColumn({ nullable: true })
	giverEmployeeId?: ID;

	@MultiORMColumn()
	receiverEmployeeId!: ID;

	@MultiORMColumn({ type: 'text' })
	message!: string;

	@MultiORMColumn({ type: 'int', default: 0 })
	points!: number;

	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	recordType?: string | null;

	@MultiORMColumn({ nullable: true })
	recordId?: ID;

	@MultiORMColumn({ default: false })
	isPrivate!: boolean;

	@MultiORMColumn({ type: 'varchar', length: 16 })
	source!: RecognitionSourceEnum;

	@MultiORMColumn({ nullable: true })
	flowId?: ID;

	/** The month its points count in, as `YYYY-MM`. */
	@MultiORMColumn({ type: 'varchar', length: 7 })
	period!: string;
}
