import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import { ID, IProjectBudget } from '@gauzy/contracts';
import {
	DELETED_KEY,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	OrganizationProject,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { ProjectBudgetVersion } from './project-budget-version.entity';
import { MikroOrmProjectBudgetRepository } from './repository/mikro-orm-project-budget.repository';

/**
 * The budget of a project (`project_budget`): which of its versions is being worked on, and which one counts. The
 * single budget on the project itself stays where it is.
 *
 * A version names its budget, so the two version ids here keep no foreign key in the database: neither row could be
 * written first. A version that is gone reads as none.
 */
@MultiORMEntity('project_budget', { mikroOrmRepository: () => MikroOrmProjectBudgetRepository })
@MultiORMPartialUniqueIndex('UQ_project_budget_project', ['organizationProjectId'], '"deletedAt" IS NULL', [
	'organizationProjectId',
	'deletedKey'
])
@MigrationKeyColumns(DELETED_KEY)
export class ProjectBudget extends TenantOrganizationBaseEntity implements IProjectBudget {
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
	@RelationId((it: ProjectBudget) => it.organizationProject)
	@MultiORMColumn({ relationId: true })
	organizationProjectId!: ID;

	/** The latest version. */
	@MultiORMManyToOne(() => ProjectBudgetVersion, { nullable: true, createForeignKeyConstraints: false })
	@JoinColumn()
	currentVersion?: ProjectBudgetVersion | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: ProjectBudget) => it.currentVersion)
	@MultiORMColumn({ nullable: true, relationId: true })
	currentVersionId?: ID | null;

	/** The version the project is measured against; none until one was approved. */
	@MultiORMManyToOne(() => ProjectBudgetVersion, { nullable: true, createForeignKeyConstraints: false })
	@JoinColumn()
	approvedVersion?: ProjectBudgetVersion | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: ProjectBudget) => it.approvedVersion)
	@MultiORMColumn({ nullable: true, relationId: true })
	approvedVersionId?: ID | null;
}
