import { IPipeline, IPipelineStage as IStage, IPipelineStageRequiredField, PipelineStageKind } from '@gauzy/contracts';
import { JoinColumn, RelationId } from 'typeorm';
import {
	IsArray,
	IsEnum,
	IsInt,
	IsNotEmpty,
	IsNumber,
	IsOptional,
	IsString,
	Max,
	MaxLength,
	Min
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
	Pipeline,
	TenantOrganizationBaseEntity
} from '../core/entities/internal';
import { JsonColumn, MultiORMColumn, MultiORMEntity, MultiORMManyToOne } from './../core/decorators/entity';
import { ColumnNumericTransformerPipe } from '../shared/pipes';
import { MikroOrmPipelineStageRepository } from './repository/mikro-orm-pipeline-stage.repository';

/**
 * The rules of a stage (`kind`, `color`, `probability`, `staleAfterDays`, `requiredFields`) are written by the CRM
 * only: the existing pipeline routes do not accept them (see `crm-fields.ts`).
 */
@MultiORMEntity('pipeline_stage', { mikroOrmRepository: () => MikroOrmPipelineStageRepository })
export class PipelineStage extends TenantOrganizationBaseEntity implements IStage {

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	public description: string;

	@ApiProperty({ type: () => Number, minimum: 1 })
	@IsNotEmpty()
	@Min(1)
	@MultiORMColumn({ type: 'int' })
	@IsNumber()
	public index: number;

	@ApiProperty({ type: () => String })
	@IsNotEmpty()
	@IsString()
	@MultiORMColumn()
	public name: string;

	/**
	 * What the stage means for the records in it.
	 */
	@ApiPropertyOptional({ type: () => String, enum: PipelineStageKind, default: PipelineStageKind.OPEN })
	@IsOptional()
	@IsEnum(PipelineStageKind)
	@MultiORMColumn({ type: 'varchar', length: 8, default: PipelineStageKind.OPEN })
	public kind?: PipelineStageKind;

	@ApiPropertyOptional({ type: () => String, maxLength: 16 })
	@IsOptional()
	@IsString()
	@MaxLength(16)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	public color?: string;

	/**
	 * The probability in percent a deal gets when it enters the stage. Null leaves the deal's own.
	 */
	@ApiPropertyOptional({ type: () => Number, minimum: 0, maximum: 100 })
	@IsOptional()
	@IsNumber()
	@Min(0)
	@Max(100)
	@MultiORMColumn({
		type: 'numeric',
		precision: 5,
		scale: 2,
		nullable: true,
		transformer: new ColumnNumericTransformerPipe()
	})
	public probability?: number;

	/**
	 * After this many days in the stage without activity a record is stale. Null means it never is.
	 */
	@ApiPropertyOptional({ type: () => Number, minimum: 1 })
	@IsOptional()
	@IsInt()
	@Min(1)
	@MultiORMColumn({ type: 'int', nullable: true })
	public staleAfterDays?: number;

	/**
	 * The fields that need a value before a record enters the stage.
	 */
	@ApiPropertyOptional({ type: () => Object, isArray: true })
	@IsOptional()
	@IsArray()
	@JsonColumn<IPipelineStageRequiredField[]>({ nullable: true, forceType: 'text' })
	public requiredFields?: IPipelineStageRequiredField[];

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/**
	 * Pipeline
	 */
	@MultiORMManyToOne(() => Pipeline, (it) => it.stages, {
		/** Database cascade action on delete. */
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	public pipeline: IPipeline;

	@ApiProperty({ type: () => String })
	@IsNotEmpty()
	@IsString()
	@RelationId((it: PipelineStage) => it.pipeline)
	@MultiORMColumn({ relationId: true })
	public pipelineId: IPipeline['id'];
}
