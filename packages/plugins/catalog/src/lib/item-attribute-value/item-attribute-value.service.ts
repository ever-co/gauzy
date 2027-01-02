import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DeepPartial, DeleteResult, FindOptionsWhere } from 'typeorm';
import { ID, IPagination } from '@gauzy/contracts';
import { CatalogCrudService } from '../catalog-crud.service';
import { ItemAttribute } from '../item-attribute/item-attribute.entity';
import { ItemAttributeService } from '../item-attribute/item-attribute.service';
import { OptionGroupLinkService } from '../item-attribute/option-group-link.service';
import { ItemAttributeKind } from '../item-master.types';
import { optionalText, requiredText, statedMembers } from '../shared/organization-record.rules';
import {
	ILanguageQuery,
	ITranslated,
	inLanguage,
	pageInLanguage,
	replaceTranslations,
	statedTranslations,
	translationsOfNew
} from '../shared/translations';
import { CreateItemAttributeValueDTO, UpdateItemAttributeValueDTO } from './dto';
import { ItemAttributeValueTranslation } from './item-attribute-value-translation.entity';
import { ItemAttributeValue } from './item-attribute-value.entity';
import { MikroOrmItemAttributeValueRepository } from './repository/mikro-orm-item-attribute-value.repository';
import { TypeOrmItemAttributeValueRepository } from './repository/type-orm-item-attribute-value.repository';

const TRANSLATED: ITranslated = { entity: ItemAttributeValueTranslation, required: 'value' };

/**
 * The values of a list attribute. A value is always read and written through its attribute, so a value of another
 * attribute is answered as one that does not exist.
 *
 * Every write is carried into the option groups that follow the attribute.
 */
@Injectable()
export class ItemAttributeValueService extends CatalogCrudService<ItemAttributeValue> {
	constructor(
		readonly typeOrmItemAttributeValueRepository: TypeOrmItemAttributeValueRepository,
		readonly mikroOrmItemAttributeValueRepository: MikroOrmItemAttributeValueRepository,
		private readonly itemAttributeService: ItemAttributeService,
		private readonly optionGroupLinkService: OptionGroupLinkService
	) {
		super(typeOrmItemAttributeValueRepository, mikroOrmItemAttributeValueRepository);
	}

	/** The values of an attribute in their order, in the default language or in the asked one. */
	public async findAllOf(attributeId: ID, query: any = {}): Promise<IPagination<ItemAttributeValue>> {
		await this.itemAttributeService.findOneByIdString(attributeId);

		const { language, where, ...options } = query as ILanguageQuery & { where?: object | object[] };
		const conditions = Array.isArray(where) && where.length ? where : [where ?? {}];
		const page = await this.findAll({
			order: { position: 'ASC', value: 'ASC' },
			...options,
			where: conditions.map((condition) => ({ ...condition, attributeId }))
		});
		return pageInLanguage(page, language, TRANSLATED);
	}

	/**
	 * One value of an attribute, in the default language or in the asked one.
	 *
	 * @throws NotFoundException When the attribute has no such value.
	 */
	public async findOneOf(attributeId: ID, id: ID, language?: string): Promise<ItemAttributeValue> {
		return inLanguage(await this.valueOf(attributeId, id), language, TRANSLATED);
	}

	/**
	 * Adds a value to a list attribute, last in its order unless a position is stated.
	 *
	 * @throws BadRequestException When the attribute has no list, or has the value or the abbreviation already.
	 */
	public async createOf(attributeId: ID, input: CreateItemAttributeValueDTO): Promise<ItemAttributeValue> {
		const attribute = await this.listAttribute(attributeId);
		const value = requiredText(input.value, 'value');
		const abbreviation = optionalText(input.abbreviation) ?? null;
		const translations = statedTranslations(input.translations, TRANSLATED);
		await this.assertFree(attribute, { value, abbreviation });

		const { id } = await super.create({
			attributeId,
			value,
			abbreviation,
			position: input.position ?? (await this.nextPosition(attributeId)),
			organizationId: attribute.organizationId,
			...(translations ? { translations: translationsOfNew(translations, attribute) } : {})
		} as DeepPartial<ItemAttributeValue>);

		return this.followed(attributeId, id);
	}

	/**
	 * Changes the members a write states. Stated translations replace those of the value.
	 *
	 * @throws BadRequestException When the attribute has the value or the abbreviation already.
	 */
	public async updateOf(attributeId: ID, id: ID, input: UpdateItemAttributeValueDTO): Promise<ItemAttributeValue> {
		const attribute = await this.listAttribute(attributeId);
		const stored = await this.valueOf(attributeId, id);
		const value = input.value === undefined ? undefined : requiredText(input.value, 'value');
		const abbreviation = optionalText(input.abbreviation);
		const translations = statedTranslations(input.translations, TRANSLATED);
		await this.assertFree(attribute, { value, abbreviation }, stored.id);

		await super.update(
			stored.id,
			statedMembers({ value, abbreviation, position: input.position ?? undefined }) as any
		);
		if (translations) {
			await replaceTranslations(
				this.typeOrmItemAttributeValueRepository.manager,
				TRANSLATED,
				stored,
				translations
			);
		}

		return this.followed(attributeId, stored.id);
	}

	/**
	 * Deletes a value no variant has, whether it is live or retired, and its options in the linked groups.
	 *
	 * @throws BadRequestException When variants have the value.
	 */
	public async deleteOf(attributeId: ID, id: ID): Promise<DeleteResult> {
		await this.itemAttributeService.findOneByIdString(attributeId);
		const value = await this.valueOf(attributeId, id, { withDeleted: true });
		const variants = await this.optionGroupLinkService.countVariantsWith({ attributeValueId: value.id });
		if (variants) {
			throw new BadRequestException(
				`${variants} variant(s) have the value "${value.value}". Soft delete it to stop offering it.`
			);
		}

		await this.optionGroupLinkService.dropValue(value);
		return super.delete(value.id, { withDeleted: true });
	}

	/** Retires a value: it is no longer offered for new variants, and the variants that have it keep it. */
	public async softRemoveOf(attributeId: ID, id: ID): Promise<ItemAttributeValue> {
		await this.itemAttributeService.findOneByIdString(attributeId);
		const value = await this.valueOf(attributeId, id);
		const retired = await super.softRemove(value.id, { relations: { translations: true } } as any);
		await this.optionGroupLinkService.dropValue(value);
		return retired;
	}

	/**
	 * Restores a retired value, and its options in the linked groups.
	 *
	 * @throws BadRequestException When the attribute has the value or the abbreviation again meanwhile.
	 */
	public async softRecoverOf(attributeId: ID, id: ID): Promise<ItemAttributeValue> {
		const attribute = await this.listAttribute(attributeId);
		const { value, abbreviation } = await this.valueOf(attributeId, id, { withDeleted: true });
		await this.assertFree(attribute, { value, abbreviation }, id);
		await super.softRecover(id, { relations: { translations: true } } as any);
		return this.followed(attributeId, id);
	}

	/** The value as it is stored now, once the linked option groups follow it. */
	private async followed(attributeId: ID, id: ID): Promise<ItemAttributeValue> {
		const value = await this.valueOf(attributeId, id);
		await this.optionGroupLinkService.followValue(value);
		return value;
	}

	private async valueOf(
		attributeId: ID,
		id: ID,
		options: { withDeleted?: boolean } = {}
	): Promise<ItemAttributeValue> {
		const { success, record } = await this.findOneOrFailByOptions({
			where: { id, attributeId } as FindOptionsWhere<ItemAttributeValue>,
			...options
		});
		if (!success) {
			throw new NotFoundException('The attribute has no such value.');
		}
		return record;
	}

	private async listAttribute(attributeId: ID): Promise<ItemAttribute> {
		const attribute = await this.itemAttributeService.findOneByIdString(attributeId);
		if (attribute.kind !== ItemAttributeKind.LIST) {
			throw new BadRequestException(`"${attribute.name}" has no list of values.`);
		}
		return attribute;
	}

	/** An attribute has a value, and an abbreviation, once: the abbreviation tells variant codes apart. */
	private async assertFree(
		attribute: ItemAttribute,
		stated: { value?: string; abbreviation?: string | null },
		exceptId?: ID
	): Promise<void> {
		for (const [member, text] of Object.entries(stated)) {
			if (!text) {
				continue;
			}
			const { success, record } = await this.findOneOrFailByWhereOptions({
				attributeId: attribute.id,
				[member]: text
			} as FindOptionsWhere<ItemAttributeValue>);
			if (success && record.id !== exceptId) {
				throw new BadRequestException(`"${attribute.name}" already has the ${member} "${text}".`);
			}
		}
	}

	private async nextPosition(attributeId: ID): Promise<number> {
		const last = await this.typeOrmItemAttributeValueRepository.maximum('position', { attributeId });
		return last === null ? 0 : Number(last) + 1;
	}
}
