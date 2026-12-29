import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { JoinColumn, RelationId } from 'typeorm';
import {
	DecimalString,
	ID,
	IKeyResult,
	IKeyResultMetric,
	IKeyResultMetricFilter,
	IKPI,
	KeyResultMetricEnum,
	KeyResultMetricStatusEnum
} from '@gauzy/contracts';
import {
	ColumnDecimalStringTransformerPipe,
	ColumnIndex,
	DELETED_KEY,
	GoalKPI,
	JsonColumn,
	KeyResult,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmKeyResultMetricRepository } from './repository/mikro-orm-key-result-metric.repository';

/** Makes a key result, or an indicator, follow a measure of tracked work (`key_result_metric`). */
@MultiORMEntity('key_result_metric', { mikroOrmRepository: () => MikroOrmKeyResultMetricRepository })
@MultiORMPartialUniqueIndex(
	'UQ_key_result_metric_key_result',
	['keyResultId'],
	'"deletedAt" IS NULL AND "keyResultId" IS NOT NULL',
	['keyResultId', 'deletedKey']
)
@MultiORMPartialUniqueIndex('UQ_key_result_metric_kpi', ['kpiId'], '"deletedAt" IS NULL AND "kpiId" IS NOT NULL', [
	'kpiId',
	'deletedKey'
])
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_key_result_metric_org_metric', ['organizationId', 'metric'])
@ColumnIndex('IDX_key_result_metric_status', ['status'])
export class KeyResultMetric extends TenantOrganizationBaseEntity implements IKeyResultMetric {
	@ApiProperty({ enum: KeyResultMetricEnum })
	@MultiORMColumn({ type: 'varchar', length: 32 })
	metric!: KeyResultMetricEnum;

	/** Whose work, and which work, the metric counts. */
	@ApiPropertyOptional({ type: () => Object })
	@JsonColumn<IKeyResultMetricFilter>({ nullable: true })
	filter?: IKeyResultMetricFilter | null;

	/** The report and its measure, when the metric is one of a report. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	reportDefinitionKey?: string | null;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	measureKey?: string | null;

	/** The time frame of the goal when no dates are set. */
	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@MultiORMColumn({ type: 'date', nullable: true })
	fromDate?: string | null;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@MultiORMColumn({ type: 'date', nullable: true })
	toDate?: string | null;

	/** An exact decimal, since it may be an amount of money. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	lastValue?: DecimalString | null;

	@ApiPropertyOptional({ type: () => Date })
	@MultiORMColumn({ nullable: true })
	lastRefreshedAt?: Date | null;

	@ApiProperty({ enum: KeyResultMetricStatusEnum, default: KeyResultMetricStatusEnum.OK })
	@MultiORMColumn({ type: 'varchar', length: 24, default: KeyResultMetricStatusEnum.OK })
	status!: KeyResultMetricStatusEnum;

	/** Why the last refresh failed. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ type: 'text', nullable: true })
	error?: string | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** The key result the metric moves, or none when it moves an indicator. */
	@MultiORMManyToOne(() => KeyResult, { nullable: true, onDelete: 'CASCADE' })
	@JoinColumn()
	keyResult?: IKeyResult | null;

	@ApiPropertyOptional({ type: () => String })
	@RelationId((it: KeyResultMetric) => it.keyResult)
	@MultiORMColumn({ nullable: true, relationId: true })
	keyResultId?: ID | null;

	@MultiORMManyToOne(() => GoalKPI, { nullable: true, onDelete: 'CASCADE' })
	@JoinColumn()
	kpi?: IKPI | null;

	@ApiPropertyOptional({ type: () => String })
	@RelationId((it: KeyResultMetric) => it.kpi)
	@MultiORMColumn({ nullable: true, relationId: true })
	kpiId?: ID | null;
}
