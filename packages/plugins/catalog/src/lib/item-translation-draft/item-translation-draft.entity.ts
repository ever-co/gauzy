import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { ID, IItemTranslationDraft, ItemTranslationDraftStatus } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity,
	migrationOwnedTable
} from '@gauzy/core';
import { migrationOwnedUniqueIndex } from '../shared/migration-owned-unique-index';
import { MikroOrmItemTranslationDraftRepository } from './repository/mikro-orm-item-translation-draft.repository';

/**
 * A machine draft of one translated field of a catalogue record (an item, a group, a brand, an attribute, a value or
 * a unit), kept off documents and customer pages until a person approves it. One open draft per record, language
 * and field; an approved or rejected draft stays as the record of what was proposed.
 */
@ColumnIndex(
	'UQ_item_translation_draft_open',
	['entityType', 'entityId', 'languageCode', 'field'],
	migrationOwnedUniqueIndex(`"status" = 'DRAFT' AND "deletedAt" IS NULL`)
)
@MultiORMEntity(
	'item_translation_draft',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmItemTranslationDraftRepository })
)
export class ItemTranslationDraft extends TenantOrganizationBaseEntity implements IItemTranslationDraft {
	@ApiProperty({ type: () => String, maxLength: 32 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(32)
	@MultiORMColumn({ type: 'varchar', length: 32 })
	entityType: string;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	entityId: ID;

	@ApiProperty({ type: () => String, maxLength: 8 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(8)
	@MultiORMColumn({ type: 'varchar', length: 8 })
	languageCode: string;

	@ApiProperty({ type: () => String, maxLength: 32 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(32)
	@MultiORMColumn({ type: 'varchar', length: 32 })
	field: string;

	@ApiProperty({ type: () => String })
	@IsString()
	@MultiORMColumn({ type: 'text' })
	value: string;

	@ApiProperty({ type: () => String, enum: ItemTranslationDraftStatus, default: ItemTranslationDraftStatus.DRAFT })
	@IsEnum(ItemTranslationDraftStatus)
	@MultiORMColumn({ type: 'varchar', length: 12, default: ItemTranslationDraftStatus.DRAFT })
	status: ItemTranslationDraftStatus;

	/** Who asked for the draft. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	createdById?: ID;
}
