import { Injectable } from '@nestjs/common';
import { In, FindOptionsWhere } from 'typeorm';
import { ProductOptionGroupTranslation } from './../core/entities/internal';
import { RequestContext } from './../core/context';
import { assertPlainReferencesNotForeign, PlainReferenceColumns, TenantAwareCrudService } from './../core/crud';
import { IPartialEntity } from './../core/crud/icrud.service';
import { IProductOptionGroupTranslation, IProductOptionGroupTranslatable } from '@gauzy/contracts';
import { ProductOptionGroup } from './product-option-group.entity';
import { MikroOrmProductOptionGroupRepository } from './repository/mikro-orm-product-option-group.repository';
import { TypeOrmProductOptionGroupRepository } from './repository/type-orm-product-option-group.repository';
import { TypeOrmProductOptionGroupTranslationRepository } from './repository/type-orm-product-option-group-translation.repository';
import { assertTranslationsOfTenant } from './translation-ownership.helper';

/** The catalogue's attribute an option group follows, which the group has no relation to. */
const PRODUCT_OPTION_GROUP_REFERENCES: PlainReferenceColumns = { attributeId: 'item_attribute' };

@Injectable()
export class ProductOptionGroupService extends TenantAwareCrudService<ProductOptionGroup> {
	constructor(
		typeOrmProductOptionGroupRepository: TypeOrmProductOptionGroupRepository,
		mikroOrmProductOptionGroupRepository: MikroOrmProductOptionGroupRepository,
		readonly typeOrmProductOptionGroupTranslationRepository: TypeOrmProductOptionGroupTranslationRepository
	) {
		super(typeOrmProductOptionGroupRepository, mikroOrmProductOptionGroupRepository);
	}

	/** @throws ForbiddenException when its attribute belongs to another tenant. */
	public async saveMany(entities: IPartialEntity<ProductOptionGroup>[]): Promise<ProductOptionGroup[]> {
		await this.assertReferencesNotForeign(entities);
		return await super.saveMany(entities);
	}

	/**
	 * Holds the plain id columns of an option group to the caller's tenant: no relation declares them, so the check `create` and
	 * `save` of the CRUD base make does not see them.
	 */
	private async assertReferencesNotForeign(written: object | object[]): Promise<void> {
		await assertPlainReferencesNotForeign(
			this.typeOrmRepository.manager,
			written,
			PRODUCT_OPTION_GROUP_REFERENCES,
			RequestContext.currentTenantId()
		);
	}

	async deleteBulk(productOptionGroupsInput: IProductOptionGroupTranslatable[]): Promise<void> {
		const ids = (productOptionGroupsInput ?? [])
			.filter((g): g is IProductOptionGroupTranslatable & { id: string } => 'id' in g && !!g.id)
			.map((g) => g.id);
		if (ids.length > 0) {
			await this.delete({ id: In(ids) } as FindOptionsWhere<ProductOptionGroup>);
		}
	}

	async createTranslations(
		optionGroupTranslations: ProductOptionGroupTranslation[]
	): Promise<ProductOptionGroupTranslation[]> {
		await assertTranslationsOfTenant(
			this.typeOrmProductOptionGroupTranslationRepository,
			optionGroupTranslations,
			this.typeOrmRepository
		);
		return this.typeOrmProductOptionGroupTranslationRepository.save(optionGroupTranslations);
	}

	async createTranslation(
		optionGroupTranslation: ProductOptionGroupTranslation
	): Promise<ProductOptionGroupTranslation> {
		await assertTranslationsOfTenant(
			this.typeOrmProductOptionGroupTranslationRepository,
			optionGroupTranslation,
			this.typeOrmRepository
		);
		return this.typeOrmProductOptionGroupTranslationRepository.save(optionGroupTranslation);
	}

	async deleteGroupTranslationsBulk(productOptionGroupTranslationsInput: IProductOptionGroupTranslation[]) {
		await assertTranslationsOfTenant(
			this.typeOrmProductOptionGroupTranslationRepository,
			productOptionGroupTranslationsInput
		);
		return this.typeOrmProductOptionGroupTranslationRepository.remove(productOptionGroupTranslationsInput as any);
	}
}
