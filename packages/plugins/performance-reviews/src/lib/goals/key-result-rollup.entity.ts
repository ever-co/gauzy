import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { JoinColumn, RelationId } from 'typeorm';
import { ID, IKeyResult, IKeyResultRollup, KeyResultRollupModeEnum } from '@gauzy/contracts';
import {
	DELETED_KEY,
	KeyResult,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmKeyResultRollupRepository } from './repository/mikro-orm-key-result-rollup.repository';

/** Makes a key result follow the goals aligned to it (`key_result_rollup`). */
@MultiORMEntity('key_result_rollup', { mikroOrmRepository: () => MikroOrmKeyResultRollupRepository })
@MultiORMPartialUniqueIndex('UQ_key_result_rollup_key_result', ['keyResultId'], '"deletedAt" IS NULL', [
	'keyResultId',
	'deletedKey'
])
@MigrationKeyColumns(DELETED_KEY)
export class KeyResultRollup extends TenantOrganizationBaseEntity implements IKeyResultRollup {
	@ApiProperty({ enum: KeyResultRollupModeEnum })
	@MultiORMColumn({ type: 'varchar', length: 16 })
	mode!: KeyResultRollupModeEnum;

	@ApiPropertyOptional({ type: () => Date })
	@MultiORMColumn({ nullable: true })
	lastComputedAt?: Date | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => KeyResult, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	keyResult?: IKeyResult;

	@ApiProperty({ type: () => String })
	@RelationId((it: KeyResultRollup) => it.keyResult)
	@MultiORMColumn({ relationId: true })
	keyResultId!: ID;
}
