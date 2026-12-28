import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsUUID } from 'class-validator';
import { ID, IProjectStakeholder } from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	OrganizationContact,
	OrganizationProject,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmProjectStakeholderRepository } from './repository/mikro-orm-project-stakeholder.repository';

/**
 * A person of the client who follows a project (`project_stakeholder`), and what they may see of it. Someone who no
 * longer follows it is revoked, and stays in its history.
 */
@MultiORMEntity('project_stakeholder', { mikroOrmRepository: () => MikroOrmProjectStakeholderRepository })
@MultiORMPartialUniqueIndex(
	'UQ_project_stakeholder_project_contact',
	['organizationProjectId', 'organizationContactId'],
	'"deletedAt" IS NULL',
	['organizationProjectId', 'organizationContactId', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
export class ProjectStakeholder extends TenantOrganizationBaseEntity implements IProjectStakeholder {
	@ApiProperty({ type: () => Boolean })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	canSeeTime!: boolean;

	@ApiProperty({ type: () => Boolean })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	canSeeFiles!: boolean;

	@ApiProperty({ type: () => Boolean })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	receivesUpdates!: boolean;

	/** When the welcome email went out; it goes out once. */
	@ApiPropertyOptional({ type: () => Date })
	@MultiORMColumn({ nullable: true })
	welcomedAt?: Date | null;

	@ApiPropertyOptional({ type: () => Date })
	@MultiORMColumn({ nullable: true })
	revokedAt?: Date | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => OrganizationProject, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	organizationProject?: OrganizationProject;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ProjectStakeholder) => it.organizationProject)
	@MultiORMColumn({ relationId: true })
	organizationProjectId!: ID;

	@MultiORMManyToOne(() => OrganizationContact, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	organizationContact?: OrganizationContact;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ProjectStakeholder) => it.organizationContact)
	@ColumnIndex()
	@MultiORMColumn({ relationId: true })
	organizationContactId!: ID;
}
