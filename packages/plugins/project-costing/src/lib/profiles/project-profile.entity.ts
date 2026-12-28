import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import {
	CurrencyCode,
	DecimalString,
	ID,
	IProjectHealthReason,
	IProjectProfile,
	ProjectContractSource,
	ProjectHealth,
	ProjectProgressMethod,
	TaskPriorityEnum
} from '@gauzy/contracts';
import {
	ColumnIndex,
	JsonColumn,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	OrganizationDepartment,
	OrganizationProject,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AMOUNT_COLUMN, PERCENT_COLUMN, TOTAL_SECONDS_COLUMN } from '../project-costing-columns';
import { ProjectType } from '../project-types/project-type.entity';
import { WorkActivityType } from '../work-activity-types/work-activity-type.entity';
import { MikroOrmProjectProfileRepository } from './repository/mikro-orm-project-profile.repository';

/**
 * What project costing knows of a project (`project_profile`), one row per project and none until it is needed. The
 * project keeps its own name, dates, status, billing method and budget; nothing of it is copied here.
 */
@MultiORMEntity('project_profile', { mikroOrmRepository: () => MikroOrmProjectProfileRepository })
@ColumnIndex('UQ_project_profile_project', ['organizationProjectId'], { unique: true })
@ColumnIndex('IDX_project_profile_organization_type', ['organizationId', 'projectTypeId'])
@ColumnIndex('IDX_project_profile_organization_health', ['organizationId', 'health'])
export class ProjectProfile extends TenantOrganizationBaseEntity implements IProjectProfile {
	@ApiPropertyOptional({ enum: TaskPriorityEnum })
	@IsOptional()
	@IsEnum(TaskPriorityEnum)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	priority?: TaskPriorityEnum | null;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	contractValue?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String, maxLength: 3 })
	@IsOptional()
	@IsString()
	@MaxLength(3)
	@MultiORMColumn({ type: 'varchar', length: 3, nullable: true })
	contractCurrency?: CurrencyCode | null;

	@ApiProperty({ enum: ProjectContractSource })
	@IsEnum(ProjectContractSource)
	@MultiORMColumn({ type: 'varchar', length: 16, default: ProjectContractSource.TYPED })
	contractSource!: ProjectContractSource;

	@ApiProperty({ enum: ProjectProgressMethod })
	@IsEnum(ProjectProgressMethod)
	@MultiORMColumn({ type: 'varchar', length: 16, default: ProjectProgressMethod.MANUAL })
	progressMethod!: ProjectProgressMethod;

	/** With the manual method: the progress typed, 0 to 100. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...PERCENT_COLUMN, nullable: true })
	manualProgress?: DecimalString | null;

	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...PERCENT_COLUMN, default: 0 })
	progress!: DecimalString;

	@ApiPropertyOptional({ type: () => Date })
	@MultiORMColumn({ nullable: true })
	actualStart?: Date | null;

	@ApiPropertyOptional({ type: () => Date })
	@MultiORMColumn({ nullable: true })
	actualEnd?: Date | null;

	@ApiProperty({ type: () => Number })
	@MultiORMColumn(TOTAL_SECONDS_COLUMN)
	trackedSeconds!: number;

	@ApiProperty({ type: () => Number })
	@MultiORMColumn(TOTAL_SECONDS_COLUMN)
	approvedSeconds!: number;

	@ApiProperty({ type: () => Number })
	@MultiORMColumn(TOTAL_SECONDS_COLUMN)
	billableSeconds!: number;

	@ApiProperty({ type: () => Number })
	@MultiORMColumn(TOTAL_SECONDS_COLUMN)
	billedSeconds!: number;

	/** The baseline the project is compared with. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	currentBaselineId?: ID | null;

	@ApiPropertyOptional({ enum: ProjectHealth })
	@IsOptional()
	@IsEnum(ProjectHealth)
	@MultiORMColumn({ type: 'varchar', length: 12, nullable: true })
	health?: ProjectHealth | null;

	@ApiPropertyOptional({ type: () => Object, isArray: true })
	@JsonColumn<IProjectHealthReason[]>({ nullable: true, forceType: 'text' })
	healthReasons?: IProjectHealthReason[] | null;

	/** Raised on every save, so that a save made on an older one is told so. */
	@ApiProperty({ type: () => Number })
	@MultiORMColumn({ type: 'integer', default: 1 })
	version!: number;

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
	@RelationId((it: ProjectProfile) => it.organizationProject)
	@MultiORMColumn({ relationId: true })
	organizationProjectId!: ID;

	@MultiORMManyToOne(() => ProjectType, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	projectType?: ProjectType | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: ProjectProfile) => it.projectType)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	projectTypeId?: ID | null;

	@MultiORMManyToOne(() => OrganizationDepartment, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	department?: OrganizationDepartment | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: ProjectProfile) => it.department)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	departmentId?: ID | null;

	/**
	 * The activity type of time tracked on the project without one. Its table is created after this one, so the
	 * database keeps no foreign key: a type that is gone reads as none.
	 */
	@MultiORMManyToOne(() => WorkActivityType, { nullable: true, createForeignKeyConstraints: false })
	@JoinColumn()
	defaultActivityType?: WorkActivityType | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: ProjectProfile) => it.defaultActivityType)
	@MultiORMColumn({ nullable: true, relationId: true })
	defaultActivityTypeId?: ID | null;
}
