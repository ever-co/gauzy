import { IsBoolean, IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IPipeline, IPipelineStage, PipelineKind } from '@gauzy/contracts';
import { PipelineStage, TenantOrganizationBaseEntity } from '../core/entities/internal';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, MultiORMOneToMany } from './../core/decorators/entity';
import { MikroOrmPipelineRepository } from './repository/mikro-orm-pipeline.repository';

/** `kind` and `isDefault` are written by the CRM only: the existing pipeline routes do not accept them (see `crm-fields.ts`). */
@ColumnIndex('IDX_pipeline_org_kind_default', ['organizationId', 'kind', 'isDefault'])
@MultiORMEntity('pipeline', { mikroOrmRepository: () => MikroOrmPipelineRepository })
export class Pipeline extends TenantOrganizationBaseEntity implements IPipeline {
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	public description: string;

	@ApiProperty({ type: () => String })
	@IsNotEmpty()
	@IsString()
	@MultiORMColumn()
	public name: string;

	/**
	 * Whether the pipeline serves deals or leads.
	 */
	@ApiPropertyOptional({ type: () => String, enum: PipelineKind, default: PipelineKind.DEAL })
	@IsOptional()
	@IsEnum(PipelineKind)
	@MultiORMColumn({ type: 'varchar', length: 8, default: PipelineKind.DEAL })
	public kind?: PipelineKind;

	/**
	 * The pipeline new records of its kind start in.
	 */
	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	public isDefault?: boolean;

	/*
	|--------------------------------------------------------------------------
	| @OneToMany
	|--------------------------------------------------------------------------
	*/
	@MultiORMOneToMany(() => PipelineStage, (it) => it.pipeline, {
		cascade: ['insert']
	})
	public stages: IPipelineStage[];

	/*
	|--------------------------------------------------------------------------
	| EventSubscriber
	|--------------------------------------------------------------------------
	*/
	/**
	 * 	@BeforeInsert
	 */
	public __before_persist?(): void {
		const pipelineId = this.id ? { pipelineId: this.id } : {};
		let index = 0;

		if (this.stages) {
			this.stages.forEach((stage) => {
				Object.assign(stage, pipelineId, { index: ++index });
			});
		}
	}
}
