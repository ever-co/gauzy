import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { IOrganizationBranch } from '@gauzy/contracts';
import {
	DELETED_KEY,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmOrganizationBranchRepository } from '../repositories/mikro-orm-organization-branch.repository';

/**
 * A place where people work (`organization_branch`). Its postal address, country, subdivision and coordinates are a
 * row of the address book the branch owns.
 */
@MultiORMEntity('organization_branch', { mikroOrmRepository: () => MikroOrmOrganizationBranchRepository })
@MultiORMPartialUniqueIndex(
	'UQ_organization_branch_org_code',
	['organizationId', 'code'],
	'"deletedAt" IS NULL AND "code" IS NOT NULL',
	['organizationId', 'code', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
export class OrganizationBranch extends TenantOrganizationBaseEntity implements IOrganizationBranch {
	@ApiProperty({ type: () => String, maxLength: 255 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255 })
	name!: string;

	/** Unique in the organization. */
	@ApiPropertyOptional({ type: () => String, maxLength: 32 })
	@IsOptional()
	@IsString()
	@MaxLength(32)
	@MultiORMColumn({ type: 'varchar', length: 32, nullable: true })
	code?: string | null;

	/** An IANA zone name, for example `Europe/Berlin`. */
	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	timeZone?: string | null;
}
