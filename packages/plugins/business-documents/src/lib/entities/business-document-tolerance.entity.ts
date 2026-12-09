import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { DecimalString, DocumentRollUp, ID, ITolerance, ToleranceSubjectType } from '@gauzy/contracts';
import {
	ColumnDecimalStringTransformerPipe,
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmBusinessDocumentToleranceRepository } from '../repositories/mikro-orm-business-document-tolerance.repository';

/**
 * The over- and under-fulfilment a roll-up allows for one subject (`business_document_tolerance`): the
 * organization, an item group, an item or a party. `subjectKey` repeats `subjectId`, or holds `NIL_ID` for the
 * organization, so that one live tolerance per subject holds for the organization's too.
 */
@MultiORMEntity('business_document_tolerance', {
	mikroOrmRepository: () => MikroOrmBusinessDocumentToleranceRepository
})
@ColumnIndex('UQ_business_document_tolerance_subject', ['organizationId', 'rollUp', 'subjectType', 'subjectKey'], {
	unique: true,
	where: '"deletedAt" IS NULL'
})
export class BusinessDocumentTolerance extends TenantOrganizationBaseEntity implements ITolerance {
	@ApiProperty({ enum: DocumentRollUp })
	@IsEnum(DocumentRollUp)
	@MultiORMColumn({ type: 'varchar', length: 12 })
	rollUp!: DocumentRollUp;

	@ApiProperty({ enum: ToleranceSubjectType })
	@IsEnum(ToleranceSubjectType)
	@MultiORMColumn({ type: 'varchar', length: 12 })
	subjectType!: ToleranceSubjectType;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	subjectId?: ID;

	@ApiProperty({ type: () => String, maxLength: 36 })
	@IsString()
	@MaxLength(36)
	@MultiORMColumn({ type: 'varchar', length: 36 })
	subjectKey!: string;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 9,
		scale: 4,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(9, 4)
	})
	overPercent?: DecimalString;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	overQuantity?: DecimalString;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 9,
		scale: 4,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(9, 4)
	})
	underPercent?: DecimalString;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	underQuantity?: DecimalString;
}
