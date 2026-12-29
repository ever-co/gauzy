import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IFocusArea, PERFORMANCE_LIMITS } from '@gauzy/contracts';
import {
	DELETED_KEY,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmFocusAreaRepository } from './repository/mikro-orm-focus-area.repository';

/** An area of work templates weight and goals belong to (`focus_area`). */
@MultiORMEntity('focus_area', { mikroOrmRepository: () => MikroOrmFocusAreaRepository })
@MultiORMPartialUniqueIndex('UQ_focus_area_org_name', ['organizationId', 'name'], '"deletedAt" IS NULL', [
	'organizationId',
	'name',
	'deletedKey'
])
@MigrationKeyColumns(DELETED_KEY)
export class FocusArea extends TenantOrganizationBaseEntity implements IFocusArea {
	@ApiProperty({ type: () => String, maxLength: PERFORMANCE_LIMITS.maxNameLength })
	@MultiORMColumn({ type: 'varchar', length: PERFORMANCE_LIMITS.maxNameLength })
	name!: string;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ type: 'text', nullable: true })
	description?: string | null;
}
