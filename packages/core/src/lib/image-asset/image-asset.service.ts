import { BadRequestException, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { DeepPartial, FindOptionsWhere, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ID, IImageAsset } from '@gauzy/contracts';
import { RequestContext } from './../core/context';
import { TenantAwareCrudService } from './../core/crud';
import { MikroOrmImageAssetRepository } from './repository/mikro-orm-image-asset.repository';
import { TypeOrmImageAssetRepository } from './repository/type-orm-image-asset.repository';
import { ImageAsset } from './image-asset.entity';
import { assertFilesOfTenant } from './image-asset-files';

@Injectable()
export class ImageAssetService extends TenantAwareCrudService<ImageAsset> {
	constructor(
		typeOrmImageAssetRepository: TypeOrmImageAssetRepository,
		mikroOrmImageAssetRepository: MikroOrmImageAssetRepository
	) {
		super(typeOrmImageAssetRepository, mikroOrmImageAssetRepository);
	}

	/**
	 * Create an image asset a caller describes: the files it names must be the tenant's own, or web addresses.
	 *
	 * @param entity
	 * @returns
	 */
	public async create(entity: DeepPartial<ImageAsset>): Promise<IImageAsset> {
		await assertFilesOfTenant(entity, RequestContext.currentTenantId(), () => this.findStoredFiles(entity.id));
		return await this.createUploaded(entity);
	}

	/**
	 * Create the image asset of a file this server has just stored, under the name the storage gave it.
	 *
	 * @param entity
	 * @returns
	 */
	public async createUploaded(entity: DeepPartial<ImageAsset>): Promise<IImageAsset> {
		const user = RequestContext.currentUser();
		try {
			return await super.create(entity);
		} catch (error) {
			console.log(`Error while creating image assets for user (${user.name})`, error);
			throw new BadRequestException(error);
		}
	}

	/**
	 * Update an image asset. A file it newly names must be the tenant's own, or a web address.
	 *
	 * @param criteria
	 * @param values
	 * @returns
	 */
	public async update(
		criteria: ID | FindOptionsWhere<ImageAsset>,
		values: QueryDeepPartialEntity<ImageAsset>
	): Promise<ImageAsset | UpdateResult> {
		const id = typeof criteria === 'string' ? criteria : undefined;
		await assertFilesOfTenant(values, RequestContext.currentTenantId(), () => this.findStoredFiles(id));
		return await super.update(criteria, values);
	}

	private async findStoredFiles(id: ID | undefined): Promise<ImageAsset | null> {
		if (!id) {
			return null;
		}
		const { record } = await this.findOneOrFailByIdString(id);
		return record ?? null;
	}

	async deleteAsset(imageId: string): Promise<ImageAsset> {
		const result = await this.findOneByIdString(imageId, {
			relations: {
				productGallery: true,
				productFeaturedImage: true
			}
		});

		if (!result) {
			throw new HttpException('Image asset not found', HttpStatus.NOT_FOUND);
		}

		if (result.productGallery?.length || result.productFeaturedImage?.length) {
			throw new HttpException('Image is under use', HttpStatus.BAD_REQUEST);
		}

		await this.delete(imageId);
		return result;
	}
}
