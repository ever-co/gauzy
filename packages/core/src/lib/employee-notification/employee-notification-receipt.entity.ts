import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDate, IsOptional } from 'class-validator';
import { IEmployeeNotificationReceipt } from '@gauzy/contracts';
import { TenantOrganizationBaseEntity } from '../core/entities/internal';
import { MultiORMColumn, MultiORMEntity } from '../core/decorators/entity';

/**
 * The receipt of a notice a dedupe key sent to one employee through the core notification dispatcher.
 *
 * The row is the claim: its id is the one the key gives the recipient's notification, so of several processes that
 * send the same notice at once, one insert goes through and the others meet a primary key violation and file nothing.
 * It records when the notification was filed, and it stays when the notification is deleted, so the key never sends the
 * notice again. A process that stopped between its claim and its filing leaves it unfiled: a later dispatch of the key
 * takes it over and files the notification under the same id.
 */
@MultiORMEntity('employee_notification_receipt')
export class EmployeeNotificationReceipt extends TenantOrganizationBaseEntity implements IEmployeeNotificationReceipt {
	/** When the notice was claimed for filing, or taken over. */
	@ApiProperty({ type: () => Date })
	@IsDate()
	@MultiORMColumn()
	claimedAt: Date;

	/** When its notification was filed; unset while it is not. */
	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDate()
	@MultiORMColumn({ nullable: true })
	filedAt?: Date;
}
