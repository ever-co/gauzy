import { BadRequestException, Injectable } from '@nestjs/common';
import { In, FindOptionsWhere, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ID, IPagination, IProductVariant } from '@gauzy/contracts';
import { RequestContext } from './../core/context';
import { assertPlainReferencesNotForeign, TenantAwareCrudService } from './../core/crud';
import { IPartialEntity } from './../core/crud/icrud.service';
import { PRODUCT_VARIANT_REFERENCES } from './product-variant.references';
import { ProductVariant } from './product-variant.entity';
import { MikroOrmProductVariantRepository } from './repository/mikro-orm-product-variant.repository';
import { TypeOrmProductVariantRepository } from './repository/type-orm-product-variant.repository';

@Injectable()
export class ProductVariantService extends TenantAwareCrudService<ProductVariant> {
	constructor(
		typeOrmProductVariantRepository: TypeOrmProductVariantRepository,
		mikroOrmProductVariantRepository: MikroOrmProductVariantRepository
	) {
		super(typeOrmProductVariantRepository, mikroOrmProductVariantRepository);
	}

	/** @throws ForbiddenException when its tax class or a unit belongs to another tenant. */
	public async create(entity: IPartialEntity<ProductVariant>): Promise<ProductVariant> {
		await this.assertReferencesNotForeign(entity);
		return await super.create(entity);
	}

	/** @throws ForbiddenException when its tax class or a unit belongs to another tenant. */
	public async save(entity: IPartialEntity<ProductVariant>): Promise<ProductVariant> {
		await this.assertReferencesNotForeign(entity);
		return await super.save(entity);
	}

	/** @throws ForbiddenException when its tax class or a unit belongs to another tenant. */
	public async saveMany(entities: IPartialEntity<ProductVariant>[]): Promise<ProductVariant[]> {
		await this.assertReferencesNotForeign(entities);
		return await super.saveMany(entities);
	}

	/** @throws ForbiddenException when its tax class or a unit belongs to another tenant. */
	public async update(
		id: ID | FindOptionsWhere<ProductVariant>,
		partialEntity: QueryDeepPartialEntity<ProductVariant>
	): Promise<ProductVariant | UpdateResult> {
		await this.assertReferencesNotForeign(partialEntity);
		return await super.update(id, partialEntity);
	}

	/**
	 * Holds the plain id columns of a variant to the caller's tenant: no relation declares them, so the check `create` and
	 * `save` of the CRUD base make does not see them.
	 */
	private async assertReferencesNotForeign(written: object | object[]): Promise<void> {
		await assertPlainReferencesNotForeign(
			this.typeOrmRepository.manager,
			written,
			PRODUCT_VARIANT_REFERENCES,
			RequestContext.currentTenantId()
		);
	}

	/**
	 * Reads every variant of the caller's tenant, with the three rows a caller reads a variant for.
	 *
	 * **The relation is `setting`, singular**, and the plural spelling this method carried answered
	 * `500 Property "settings" was not found in "ProductVariant"` for every caller of
	 * `GET /api/product-variants`: the entity declares a one-to-one to `ProductVariantSetting` under the
	 * singular name, so a relation that names nothing is a list route that cannot be read at all. The
	 * sweep in `tools/scripts/commerce-e2e.mjs` now reads this route for that reason — a resource that is
	 * mounted and unreadable is exactly what a sweep looking for mounted resources does not see.
	 *
	 * @returns The variants, with their setting, their price and their image.
	 */
	async findAllProductVariants(): Promise<IPagination<IProductVariant>> {
		return this.findAll({
			relations: ['setting', 'price', 'image']
		});
	}

	async findAllVariantsByProductId(productId: string): Promise<IPagination<IProductVariant>> {
		return this.findAll({
			relations: ['image'],
			where: { productId: productId }
		});
	}

	async findOne(id: string): Promise<ProductVariant> {
		return await this.findOneByIdString(id, {
			relations: {
				setting: true,
				price: true,
				image: true
			}
		});
	}

	async createBulk(productVariants: ProductVariant[]): Promise<ProductVariant[]> {
		return await this.saveMany(productVariants);
	}

	async createVariant(productVariant: ProductVariant): Promise<ProductVariant> {
		return this.save(productVariant);
	}

	async updateVariant(productVariant: ProductVariant): Promise<ProductVariant> {
		return this.save(productVariant);
	}

	async deleteManyVariants(productVariants: ProductVariant[]): Promise<ProductVariant[]> {
		const ids = productVariants.map((v) => v.id).filter((id): id is string => !!id);
		if (ids.length > 0) {
			const entities = await this.find({
				where: {
					id: In(ids)
				} as FindOptionsWhere<ProductVariant>,
				relations: {
					warehouseProductVariants: true
				}
			});
			await this.deleteMany(ids);
			return entities;
		}
		return [];
	}

	async deleteFeaturedImage(id: string): Promise<IProductVariant> {
		try {
			const variant = await this.findOneByIdString(id);
			variant.image = null;
			return await this.save(variant);
		} catch (err) {
			throw new BadRequestException(err);
		}
	}
}
