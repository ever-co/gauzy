import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { ID, ITimesheetPortion, TimesheetPortionOverride, TimesheetPortionState } from '@gauzy/contracts';
import {
	ColumnIndex,
	JsonColumn,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	OrganizationProject,
	TenantOrganizationBaseEntity,
	Timesheet
} from '@gauzy/core';
import { MikroOrmTimesheetPortionRepository } from './repository/mikro-orm-timesheet-portion.repository';

/**
 * The part of a submitted timesheet that belongs to one project (`timesheet_portion`), decided by that project's
 * approvers. The timesheet keeps its own status, which stays the one every existing screen and report reads.
 */
@MultiORMEntity('timesheet_portion', { mikroOrmRepository: () => MikroOrmTimesheetPortionRepository })
@ColumnIndex('UQ_timesheet_portion_timesheet_project', ['timesheetId', 'projectKey'], { unique: true })
@ColumnIndex('IDX_timesheet_portion_organization_state', ['organizationId', 'state'])
export class TimesheetPortion extends TenantOrganizationBaseEntity implements ITimesheetPortion {
	/** The project id, or `PROJECT_KEY_NONE` for the time without a project: a null would not count as a duplicate. */
	@ApiProperty({ type: () => String, maxLength: 40 })
	@IsString()
	@MaxLength(40)
	@MultiORMColumn({ type: 'varchar', length: 40 })
	projectKey!: string;

	@ApiProperty({ type: () => Number })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'integer', default: 0 })
	seconds!: number;

	@ApiProperty({ enum: TimesheetPortionState })
	@IsEnum(TimesheetPortionState)
	@MultiORMColumn({ type: 'varchar', length: 16, default: TimesheetPortionState.PENDING })
	state!: TimesheetPortionState;

	/** The approval it was sent to, in the module that runs it. */
	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	approvalRef?: string | null;

	@ApiPropertyOptional({ type: () => String, isArray: true })
	@JsonColumn<ID[]>({ nullable: true, forceType: 'text' })
	approverUserIds?: ID[] | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	decidedById?: ID | null;

	@ApiPropertyOptional({ type: () => Date })
	@MultiORMColumn({ nullable: true })
	decidedAt?: Date | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	comment?: string | null;

	@ApiProperty({ enum: TimesheetPortionOverride })
	@IsEnum(TimesheetPortionOverride)
	@MultiORMColumn({ type: 'varchar', length: 24, default: TimesheetPortionOverride.NONE })
	overrideBy!: TimesheetPortionOverride;

	/** Raised on every decision, so that one of two concurrent decisions is told so. */
	@ApiProperty({ type: () => Number })
	@MultiORMColumn({ type: 'integer', default: 1 })
	version!: number;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => Timesheet, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	timesheet?: Timesheet;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: TimesheetPortion) => it.timesheet)
	@MultiORMColumn({ relationId: true })
	timesheetId!: ID;

	/** None: the time tracked without a project, or a project deleted since. */
	@MultiORMManyToOne(() => OrganizationProject, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	organizationProject?: OrganizationProject | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: TimesheetPortion) => it.organizationProject)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	organizationProjectId?: ID | null;
}
