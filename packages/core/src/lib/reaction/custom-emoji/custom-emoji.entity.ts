import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { EntityRepositoryType } from '@mikro-orm/core';
import { JoinColumn, RelationId } from 'typeorm';
import { ICustomEmoji, ID, IImageAsset } from '@gauzy/contracts';
import { ImageAsset, TenantOrganizationBaseEntity } from '../../core/entities/internal';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, MultiORMManyToOne } from '../../core/decorators/entity';
import { MikroOrmCustomEmojiRepository } from './repository/mikro-orm-custom-emoji.repository';

/**
 * A picture an organization adds to its emoji, written `:shortcode:` in text and in a reaction's `emoji`. Who added it
 * and when are the base entity's `createdByUserId` and `createdAt`; archiving it (`isArchived`, `archivedAt`) takes it
 * out of the picker and leaves every reaction and message that uses it as it is.
 *
 * The unique key keeps a shortcode for one picture of the organization for good, archived rows included, so an old
 * `:party:` never starts showing another picture.
 */
@MultiORMEntity('custom_emoji', { mikroOrmRepository: () => MikroOrmCustomEmojiRepository })
@ColumnIndex('IDX_custom_emoji_shortcode', ['tenantId', 'organizationId', 'shortcode'], { unique: true })
export class CustomEmoji extends TenantOrganizationBaseEntity implements ICustomEmoji {
	[EntityRepositoryType]?: MikroOrmCustomEmojiRepository;

	@ApiProperty({ type: () => String, maxLength: 64 })
	@MultiORMColumn({ length: 64 })
	shortcode: string;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** The picture. Deleting the image asset keeps the emoji, without a picture. */
	@MultiORMManyToOne(() => ImageAsset, {
		nullable: true,
		onDelete: 'SET NULL'
	})
	@JoinColumn()
	file?: IImageAsset | null;

	@ApiPropertyOptional({ type: () => String })
	@RelationId((it: CustomEmoji) => it.file)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	fileId?: ID | null;
}
