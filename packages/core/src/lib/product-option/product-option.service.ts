import { Injectable } from '@nestjs/common';
import { FindOptionsWhere, In, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { RequestContext } from './../core/context';
import { assertPlainReferencesNotForeign, PlainReferenceColumns, TenantAwareCrudService } from './../core/crud';
import { IPartialEntity } from './../core/crud/icrud.service';
import { ProductOptionTranslation } from './../core/entities/internal';
import { ID, IProductOptionTranslatable, IProductOptionTranslation } from '@gauzy/contracts';
import { ProductOption } from './product-option.entity';
import { TypeOrmProductOptionRepository } from './repository/type-orm-product-option.repository';
import { MikroOrmProductOptionRepository } from './repository/mikro-orm-product-option.repository';
import { TypeOrmProductOptionTranslationRepository } from './repository/type-orm-product-option-translation.repository';
import { assertTranslationsOfTenant } from './translation-ownership.helper';

/** The catalogue's attribute value an option stands for, which the option has no relation to. */
const PRODUCT_OPTION_REFERENCES: PlainReferenceColumns = { attributeValueId: 'item_attribute_value' };

@Injectable()
export class ProductOptionService extends TenantAwareCrudService<ProductOption> {
	constructor(
		readonly typeOrmProductOptionRepository: TypeOrmProductOptionRepository,
		readonly mikroOrmProductOptionRepository: MikroOrmProductOptionRepository,
		readonly typeOrmProductOptionTranslationRepository: TypeOrmProductOptionTranslationRepository
	) {
		super(typeOrmProductOptionRepository, mikroOrmProductOptionRepository);
	}

	/** @throws ForbiddenException when its attribute value belongs to another tenant. */
	public async create(entity: IPartialEntity<ProductOption>): Promise<ProductOption> {
		await this.assertReferencesNotForeign(entity);
		return await super.create(entity);
	}

	/** @throws ForbiddenException when its attribute value belongs to another tenant. */
	public async save(entity: IPartialEntity<ProductOption>): Promise<ProductOption> {
		await this.assertReferencesNotForeign(entity);
		return await super.save(entity);
	}

	/** @throws ForbiddenException when its attribute value belongs to another tenant. */
	public async update(
		id: ID | FindOptionsWhere<ProductOption>,
		partialEntity: QueryDeepPartialEntity<ProductOption>
	): Promise<ProductOption | UpdateResult> {
		await this.assertReferencesNotForeign(partialEntity);
		return await super.update(id, partialEntity);
	}

	/**
	 * Holds the plain id columns of an option to the caller's tenant: no relation declares them, so the check `create` and
	 * `save` of the CRUD base make does not see them.
	 */
	private async assertReferencesNotForeign(written: object): Promise<void> {
		await assertPlainReferencesNotForeign(
			this.typeOrmRepository.manager,
			written,
			PRODUCT_OPTION_REFERENCES,
			RequestContext.currentTenantId()
		);
	}

	async saveProductOptionTranslations(
		translationsInput: ProductOptionTranslation[]
	): Promise<ProductOptionTranslation[]> {
		await assertTranslationsOfTenant(
			this.typeOrmProductOptionTranslationRepository,
			translationsInput,
			this.typeOrmProductOptionRepository
		);
		return this.typeOrmProductOptionTranslationRepository.save(translationsInput);
	}

	async saveProductOptionTranslation(translationInput: ProductOptionTranslation): Promise<ProductOptionTranslation> {
		await assertTranslationsOfTenant(
			this.typeOrmProductOptionTranslationRepository,
			translationInput,
			this.typeOrmProductOptionRepository
		);
		return this.typeOrmProductOptionTranslationRepository.save(translationInput);
	}

	/**
	 * Delete multiple product options.
	 */
	async deleteBulk(productOptionsInput: IProductOptionTranslatable[]): Promise<void> {
		const ids = (productOptionsInput ?? [])
			.filter((o) => (o as ProductOption).id)
			.map((o) => (o as ProductOption).id);
		if (ids.length > 0) {
			await this.delete({ id: In(ids) } as any);
		}
	}

	async deleteOptionTranslationsBulk(productOptionTranslationsInput: IProductOptionTranslation[]) {
		await assertTranslationsOfTenant(
			this.typeOrmProductOptionTranslationRepository,
			productOptionTranslationsInput
		);
		return this.typeOrmProductOptionTranslationRepository.remove(productOptionTranslationsInput as any);
	}
}
