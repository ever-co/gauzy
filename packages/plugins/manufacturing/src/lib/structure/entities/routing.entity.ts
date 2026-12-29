import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { IRouting } from '@gauzy/contracts';
import {
	DELETED_KEY,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMOneToMany,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmRoutingRepository } from './repository/mikro-orm-routing.repository';
import { RoutingOperation } from './routing-operation.entity';

/** A reusable ordered list of operations (`routing`). One that is not active cannot be chosen. */
@MultiORMEntity('routing', { mikroOrmRepository: () => MikroOrmRoutingRepository })
@MultiORMPartialUniqueIndex('UQ_routing_organization_code', ['organizationId', 'code'], '"deletedAt" IS NULL', [
	'organizationId',
	'code',
	'deletedKey'
])
@MigrationKeyColumns(DELETED_KEY)
export class Routing extends TenantOrganizationBaseEntity implements IRouting {
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	code!: string;

	@ApiProperty({ type: () => String, maxLength: 255 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255 })
	name!: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	description?: string | null;

	/** Raised by every write of the server; a writer states the one it read. */
	@ApiProperty({ type: () => Number, readOnly: true })
	@MultiORMColumn({ type: 'integer', default: 1 })
	lockVersion!: number;

	/*
	|--------------------------------------------------------------------------
	| @OneToMany
	|--------------------------------------------------------------------------
	*/

	@MultiORMOneToMany(() => RoutingOperation, (operation) => operation.routing)
	operations?: RoutingOperation[];
}
