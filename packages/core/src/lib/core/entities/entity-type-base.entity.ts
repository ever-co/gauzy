import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty, IsUUID, ValidateIf } from 'class-validator';
import { BaseEntityEnum, IBasePerEntityType, ID } from '@gauzy/contracts';
import { TenantOrganizationBaseEntity } from '../entities/internal';
import { MultiORMColumn } from '../decorators';
import { ColumnIndex } from '../decorators/entity/column-index.decorator';
import { isRegisteredRecordTypeKey } from '../../record-type/record-type.registry';

export abstract class BasePerEntityType extends TenantOrganizationBaseEntity implements IBasePerEntityType {
	/**
	 * The type of entity type record from which notification was created
	 *
	 * A record type registered in code (a plugin's own type) is accepted as it is; every other value is checked
	 * against `BaseEntityEnum`, as before.
	 */
	@ApiProperty({ type: () => String, enum: BaseEntityEnum })
	@ValidateIf((_record: unknown, entity: unknown) => !isRegisteredRecordTypeKey(entity))
	@IsNotEmpty()
	@IsEnum(BaseEntityEnum)
	@ColumnIndex()
	@MultiORMColumn({ type: 'varchar' })
	entity: BaseEntityEnum;

	/**
	 * The ID of entity record from which notification was created
	 */
	@ApiProperty({ type: () => String })
	@IsNotEmpty()
	@IsUUID()
	@ColumnIndex()
	@MultiORMColumn()
	entityId: ID;
}
