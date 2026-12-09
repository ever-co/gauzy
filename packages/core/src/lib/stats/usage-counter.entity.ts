import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IUsageCounter, UsageGrainEnum, UsageMetric, UsageSubjectKindEnum, UsageUnit } from '@gauzy/contracts';
import { TenantOrganizationBaseEntity } from '../core/entities/internal';
import { ColumnIndex, MultiORMColumn, MultiORMEntity } from '../core/decorators/entity';
import { ColumnNumericTransformerPipe } from '../shared/pipes';
import { MikroOrmUsageCounterRepository } from './repository/mikro-orm-usage-counter.repository';

/**
 * One counter of the usage meter: the sum of what was added for a subject, metric and unit in one calendar window
 * (`UsageMeterService`).
 *
 * The unique key cannot hold `organizationId` and `subjectId` themselves: every dialect treats two nulls as
 * different values in a unique index, so the increments of a tenant-wide counter would each insert a row of their
 * own. `organizationKey` and `subjectKey` hold the same values with `*` for null, are written with their columns,
 * and make every increment of one counter meet one row.
 *
 * The key columns use the database's own collation: the meter writes each of them in one spelling (see
 * `UsageMeterService`), so MySQL's case-insensitive comparison finds the same row as PostgreSQL and SQLite.
 */
@ColumnIndex(
	'UQ_usage_counter_window',
	['tenantId', 'organizationKey', 'subjectKind', 'subjectKey', 'metric', 'unit', 'grain', 'windowStart'],
	{ unique: true }
)
@ColumnIndex('IDX_usage_counter_tenant_metric_window', ['tenantId', 'metric', 'windowStart'])
@MultiORMEntity('usage_counter', { mikroOrmRepository: () => MikroOrmUsageCounterRepository })
export class UsageCounter extends TenantOrganizationBaseEntity implements IUsageCounter {
	/** The `organizationId`, or `*` for a counter of the whole tenant. */
	@ApiProperty({ type: () => String, maxLength: 36 })
	@MultiORMColumn({ type: 'varchar', length: 36 })
	organizationKey: string;

	@ApiProperty({ type: () => String, enum: UsageSubjectKindEnum })
	@MultiORMColumn({ type: 'varchar', length: 16 })
	subjectKind: UsageSubjectKindEnum;

	@ApiPropertyOptional({ type: () => String, maxLength: 96 })
	@MultiORMColumn({ type: 'varchar', length: 96, nullable: true })
	subjectId?: string | null;

	/** The `subjectId`, or `*` for a counter without a subject. */
	@ApiProperty({ type: () => String, maxLength: 96 })
	@MultiORMColumn({ type: 'varchar', length: 96 })
	subjectKey: string;

	@ApiProperty({ type: () => String, maxLength: 96 })
	@MultiORMColumn({ type: 'varchar', length: 96 })
	metric: UsageMetric;

	@ApiProperty({ type: () => String, maxLength: 8 })
	@MultiORMColumn({ type: 'varchar', length: 8 })
	unit: UsageUnit;

	@ApiProperty({ type: () => String, enum: UsageGrainEnum })
	@MultiORMColumn({ type: 'varchar', length: 5 })
	grain: UsageGrainEnum;

	/** The first day of the window, `YYYY-MM-DD`. */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({ type: 'date' })
	windowStart: string;

	@ApiProperty({ type: () => Number })
	@MultiORMColumn({
		type: 'numeric',
		precision: 28,
		scale: 9,
		default: 0,
		transformer: new ColumnNumericTransformerPipe()
	})
	value: number;

	@ApiProperty({ type: () => Date })
	@MultiORMColumn()
	firstAt: Date;

	@ApiProperty({ type: () => Date })
	@MultiORMColumn()
	lastAt: Date;
}
