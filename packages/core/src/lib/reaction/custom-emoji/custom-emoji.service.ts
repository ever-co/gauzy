import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Injectable,
	NotFoundException
} from '@nestjs/common';
import { FindOptionsWhere, IsNull } from 'typeorm';
import { ICustomEmojiCreateInput, ICustomEmojiFindInput, ICustomEmojiView, ID } from '@gauzy/contracts';
import { RequestContext } from '../../core/context/request-context';
import { ImageAsset } from '../../core/entities/internal';
import { isUniqueViolation } from '../../core/errors/unique-violation';
import { imageAssetUrlsReady } from '../../image-asset/image-asset-urls';
import { assertCurrentUserBelongsToOrganization } from '../../user-organization/assert-organization-membership';
import { CustomEmoji } from './custom-emoji.entity';
import { TypeOrmCustomEmojiRepository } from './repository/type-orm-custom-emoji.repository';

/** The largest picture a custom emoji takes, in bytes. */
export const MAX_CUSTOM_EMOJI_BYTES = 256 * 1024;

const CUSTOM_EMOJI_NOT_FOUND = 'Custom emoji not found.';

/**
 * The custom emoji of an organization (`/api/custom-emoji`): its members list them, the holders of the manage
 * permissions add and archive them. Every read and write is scoped to the caller's tenant and to an organization they
 * belong to; another organization's emoji answers 404.
 *
 * A shortcode is unique in its organization for good: the unique key refuses a second emoji under it, archived or not,
 * so the reactions and messages that wrote `:shortcode:` keep showing the same picture. Archiving changes no reaction.
 */
@Injectable()
export class CustomEmojiService {
	constructor(private readonly typeOrmCustomEmojiRepository: TypeOrmCustomEmojiRepository) {}

	/** The organization's custom emoji by shortcode: the active ones, and the archived ones too when asked. */
	async findAll(input: ICustomEmojiFindInput): Promise<ICustomEmojiView[]> {
		await assertCurrentUserBelongsToOrganization(this.typeOrmCustomEmojiRepository.manager, input.organizationId);
		const where: FindOptionsWhere<CustomEmoji> = {
			tenantId: this.tenantIdOrFail(),
			organizationId: input.organizationId
		};
		if (input.includeArchived !== true) {
			where.isArchived = false;
		}
		const rows = await this.typeOrmCustomEmojiRepository.find({
			where,
			relations: { file: true },
			order: { shortcode: 'ASC' }
		});
		return await Promise.all(rows.map((row) => customEmojiViewOf(row)));
	}

	/** One custom emoji, archived or not. */
	async findOne(id: ID): Promise<ICustomEmojiView> {
		const row = await this.reachableOrFail(id);
		return await customEmojiViewOf(row);
	}

	/**
	 * Adds a custom emoji to an organization, the caller as its author.
	 *
	 * @throws BadRequestException when the picture is not an image asset of the organization, or is too large.
	 * @throws ConflictException when the shortcode names an emoji of the organization already, archived or not.
	 */
	async create(input: ICustomEmojiCreateInput): Promise<ICustomEmojiView> {
		await assertCurrentUserBelongsToOrganization(this.typeOrmCustomEmojiRepository.manager, input.organizationId);
		const tenantId = this.tenantIdOrFail();
		await this.assertPicture(input.fileId, tenantId, input.organizationId);
		const saved = await this.insertOrConflict({
			tenantId,
			organizationId: input.organizationId,
			shortcode: input.shortcode,
			fileId: input.fileId
		});
		return await this.findOne(saved.id);
	}

	/** Archives a custom emoji: the picker leaves it out, and every reaction and message that uses it still shows it. */
	async archive(id: ID): Promise<ICustomEmojiView> {
		const row = await this.reachableOrFail(id);
		if (!row.isArchived) {
			await this.typeOrmCustomEmojiRepository.update(
				{ id: row.id, tenantId: row.tenantId },
				{ isArchived: true, archivedAt: new Date() }
			);
		}
		return await this.findOne(id);
	}

	private tenantIdOrFail(): ID {
		const tenantId = RequestContext.currentTenantId();
		if (!tenantId) {
			throw new ForbiddenException('Custom emoji are read and written inside a tenant.');
		}
		return tenantId;
	}

	/** The emoji, in the caller's tenant and in an organization they belong to. */
	private async reachableOrFail(id: ID): Promise<CustomEmoji> {
		const row = await this.typeOrmCustomEmojiRepository.findOne({
			where: { id, tenantId: this.tenantIdOrFail() },
			relations: { file: true }
		});
		if (!row) {
			throw new NotFoundException(CUSTOM_EMOJI_NOT_FOUND);
		}
		try {
			await assertCurrentUserBelongsToOrganization(this.typeOrmCustomEmojiRepository.manager, row.organizationId);
		} catch {
			throw new NotFoundException(CUSTOM_EMOJI_NOT_FOUND);
		}
		return row;
	}

	/** The picture is an image asset of the tenant, of the organization or of none, of at most 256 KB. */
	private async assertPicture(fileId: ID, tenantId: ID, organizationId: ID): Promise<void> {
		const picture = await this.typeOrmCustomEmojiRepository.manager.getRepository(ImageAsset).findOne({
			where: [
				{ id: fileId, tenantId, organizationId },
				{ id: fileId, tenantId, organizationId: IsNull() }
			]
		});
		if (!picture) {
			throw new BadRequestException('Upload the picture of the emoji first.');
		}
		// An image asset stored without its file's size (through the generic create route) cannot be held to the limit.
		const size = Number(picture.size);
		const sizeKnown = Number.isFinite(size) && size > 0;
		if (!sizeKnown) {
			throw new BadRequestException('Upload the picture of the emoji as a file: its size is unknown.');
		}
		if (size > MAX_CUSTOM_EMOJI_BYTES) {
			throw new BadRequestException('The picture of an emoji is 256 KB at most.');
		}
	}

	private async insertOrConflict(row: Partial<CustomEmoji>): Promise<CustomEmoji> {
		try {
			return await this.typeOrmCustomEmojiRepository.save(this.typeOrmCustomEmojiRepository.create(row));
		} catch (error) {
			if (isUniqueViolation(error)) {
				throw new ConflictException(
					`:${row.shortcode}: is taken in this organization. Choose another shortcode.`
				);
			}
			throw error;
		}
	}
}

/** A custom emoji as a member sees it: its picture's addresses, and nothing else of the image asset. */
async function customEmojiViewOf(row: CustomEmoji): Promise<ICustomEmojiView> {
	await imageAssetUrlsReady(row.file);
	return {
		id: row.id,
		organizationId: row.organizationId,
		shortcode: row.shortcode,
		fileId: row.fileId ?? null,
		imageUrl: row.file?.fullUrl ?? null,
		thumbUrl: row.file?.thumbUrl ?? null,
		isArchived: row.isArchived === true,
		archivedAt: row.archivedAt ?? null,
		createdByUserId: row.createdByUserId ?? null,
		createdAt: row.createdAt
	};
}
