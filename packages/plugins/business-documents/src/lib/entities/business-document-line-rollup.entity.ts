import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsUUID } from 'class-validator';
import { DecimalString, DocumentRollUp, IBusinessDocumentLineRollup, ID } from '@gauzy/contracts';
import {
	ColumnDecimalStringTransformerPipe,
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmBusinessDocumentLineRollupRepository } from '../repositories/mikro-orm-business-document-line-rollup.repository';
import { BusinessDocumentLine } from './business-document-line.entity';

/**
 * What a source line's confirmed targets add up to for one roll-up (`business_document_line_rollup`): the
 * delivered, billed or returned quantity and amount, and what draft targets hold pending.
 */
@MultiORMEntity('business_document_line_rollup', {
	mikroOrmRepository: () => MikroOrmBusinessDocumentLineRollupRepository
})
@ColumnIndex('UQ_business_document_line_rollup_line_roll_up', ['lineId', 'rollUp'], { unique: true })
export class BusinessDocumentLineRollup extends TenantOrganizationBaseEntity implements IBusinessDocumentLineRollup {
	@ApiProperty({ enum: DocumentRollUp })
	@IsEnum(DocumentRollUp)
	@MultiORMColumn({ type: 'varchar', length: 12 })
	rollUp!: DocumentRollUp;

	@ApiProperty({ type: () => String, default: '0' })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		default: 0,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	quantity!: DecimalString;

	@ApiProperty({ type: () => String, default: '0' })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		default: 0,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	amount!: DecimalString;

	/** What draft targets hold: counted once they are confirmed. */
	@ApiProperty({ type: () => String, default: '0' })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		default: 0,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	pendingQuantity!: DecimalString;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** The line the roll-up belongs to. Cascaded: it goes with its line. */
	@MultiORMManyToOne(() => BusinessDocumentLine, (it) => it.rollups, {
		nullable: false,
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	line?: BusinessDocumentLine;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: BusinessDocumentLineRollup) => it.line)
	@MultiORMColumn({ relationId: true })
	lineId!: ID;
}
