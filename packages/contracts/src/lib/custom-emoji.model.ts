import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { IImageAsset } from './image-asset.model';

/**
 * A picture an organization adds to its emoji. Text and reactions write it `:shortcode:` (a reaction's `emoji` holds
 * that text), and a shortcode names one picture for good: it stays taken once the emoji is archived, so old reactions
 * and messages keep showing the same picture.
 */
export interface ICustomEmoji extends IBasePerTenantAndOrganizationEntityModel {
	/** Lowercase letters, digits, `_`, `+` and `-`, without the colons; unique in the organization. */
	shortcode: string;
	/** The image asset holding the picture; null once that asset was deleted. */
	fileId?: ID | null;
	file?: IImageAsset | null;
}

/** A new custom emoji of an organization. */
export interface ICustomEmojiCreateInput {
	organizationId: ID;
	shortcode: string;
	fileId: ID;
}

/** The custom emoji of one organization. */
export interface ICustomEmojiFindInput {
	organizationId: ID;
	/** Archived emoji too, which old reactions and messages still show; the picker leaves them out. */
	includeArchived?: boolean;
}

/** A custom emoji as a member of its organization sees it. */
export interface ICustomEmojiView {
	id: ID;
	organizationId: ID;
	shortcode: string;
	fileId: ID | null;
	imageUrl: string | null;
	thumbUrl: string | null;
	isArchived: boolean;
	archivedAt: Date | null;
	createdByUserId: ID | null;
	createdAt: Date;
}
