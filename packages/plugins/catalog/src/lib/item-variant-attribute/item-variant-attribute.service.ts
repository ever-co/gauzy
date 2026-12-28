import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DeepPartial, EntityManager, FindOptionsWhere, In, IsNull } from 'typeorm';
import { ID } from '@gauzy/contracts';
import {
	ProductOption,
	ProductOptionGroup,
	ProductVariant,
	RequestContext,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { CatalogCrudService } from '../catalog-crud.service';
import { ItemAttributeTranslation } from '../item-attribute/item-attribute-translation.entity';
import { ItemAttribute } from '../item-attribute/item-attribute.entity';
import { IAttributeValueInput, checkedAttributeValue } from '../item-attribute/item-attribute.rules';
import { ItemAttributeValueTranslation } from '../item-attribute-value/item-attribute-value-translation.entity';
import { ItemAttributeValue } from '../item-attribute-value/item-attribute-value.entity';
import { ItemAttributeKind } from '../item-master.types';
import { inLanguage } from '../shared/translations';
import { CreateItemVariantAttributeDTO, UpdateItemVariantAttributeDTO, VariantAttributeChoiceDTO } from './dto';
import { ItemVariantAttribute } from './item-variant-attribute.entity';
import { MikroOrmItemVariantAttributeRepository } from './repository/mikro-orm-item-variant-attribute.repository';
import { TypeOrmItemVariantAttributeRepository } from './repository/type-orm-item-variant-attribute.repository';
import { VariantAttributeValue } from './variant-attribute-value.model';

/** The options a variant gets and loses when its list values change. */
interface IOptionChange {
	added: ID[];
	removed: ID[];
}

/**
 * What the variants of an organization are, by its attributes.
 *
 * A number of a range attribute or a text is a row of its own. A value of a list attribute is the variant's option in
 * the option group that follows the attribute, so nothing is kept twice, and the routes that know variants by their
 * options see the change.
 */
@Injectable()
export class ItemVariantAttributeService extends CatalogCrudService<ItemVariantAttribute> {
	constructor(
		readonly typeOrmItemVariantAttributeRepository: TypeOrmItemVariantAttributeRepository,
		readonly mikroOrmItemVariantAttributeRepository: MikroOrmItemVariantAttributeRepository
	) {
		super(typeOrmItemVariantAttributeRepository, mikroOrmItemVariantAttributeRepository);
	}

	/**
	 * Gives a variant its number or its text of an attribute.
	 *
	 * @throws BadRequestException When the attribute does not allow the value, or the variant has one already.
	 * @throws NotFoundException When the variant or the attribute is not of the caller's organization.
	 */
	public override async create(input: any): Promise<ItemVariantAttribute> {
		const { variantId, attributeId, ...stated } = input as CreateItemVariantAttributeDTO;
		const variant = await this.reachableVariant(variantId);
		const attribute = await this.attributeFor(variant, attributeId);
		const value = checkedAttributeValue(attribute, stated);
		await this.assertNoValue(variantId, attribute);

		const { id } = await super.create({
			variantId,
			attributeId,
			...value,
			organizationId: variant.organizationId
		} as DeepPartial<ItemVariantAttribute>);
		return this.findOneByIdString(id);
	}

	/**
	 * Changes the value of a variant; its variant and its attribute stay.
	 *
	 * @throws BadRequestException When the attribute does not allow the value.
	 */
	public override async update(id: any, input: any): Promise<ItemVariantAttribute> {
		const stored = await this.findOneByIdString(id as ID);
		const attribute = await this.attributeFor(stored, stored.attributeId);
		const { numericValue, textValue } = input as UpdateItemVariantAttributeDTO;

		await super.update(stored.id, checkedAttributeValue(attribute, { numericValue, textValue }) as any);
		return this.findOneByIdString(stored.id);
	}

	/**
	 * Restores a retired value of a variant.
	 *
	 * @throws BadRequestException When the variant has another value meanwhile, or the attribute no longer allows it.
	 */
	public override async softRecover(id: ID): Promise<ItemVariantAttribute> {
		const retired = await this.findOneByIdString(id, { withDeleted: true });
		const attribute = await this.attributeFor(retired, retired.attributeId);
		checkedAttributeValue(attribute, retired);
		await this.assertNoValue(retired.variantId, attribute, retired.id);

		await super.softRecover(id);
		return this.findOneByIdString(id);
	}

	/**
	 * Everything a variant is by the attributes of its organization, in the order of the attributes: the numbers and
	 * texts it holds, and the list values its options are.
	 *
	 * @throws NotFoundException When the variant is not of the caller's organization.
	 */
	public async findByVariant(variantId: ID, language?: string): Promise<VariantAttributeValue[]> {
		const { manager } = this.typeOrmItemVariantAttributeRepository;
		const { tenantId } = await this.reachableVariant(variantId);

		const rows = await manager.find(ItemVariantAttribute, { where: { variantId, tenantId } });
		const options = await this.optionsWithValue(manager, variantId);
		// A retired value or attribute is still what the variant is.
		const values = await manager.find(ItemAttributeValue, {
			where: { id: In(options.map(({ attributeValueId }) => attributeValueId)), tenantId },
			withDeleted: true
		});
		const attributes = await manager.find(ItemAttribute, {
			where: { id: In([...rows, ...values].map(({ attributeId }) => attributeId)), tenantId },
			withDeleted: true,
			order: { position: 'ASC', code: 'ASC' }
		});

		return attributes.flatMap((attribute) => {
			const { name } = inLanguage(attribute, language, { entity: ItemAttributeTranslation, required: 'name' });
			const answer = { attributeId: attribute.id, code: attribute.code, name, kind: attribute.kind };
			const held = rows
				.filter(({ attributeId }) => attributeId === attribute.id)
				.map(({ numericValue, textValue }) => ({ ...answer, numericValue, textValue }));
			const chosen = values
				.filter(({ attributeId }) => attributeId === attribute.id)
				.map((row) => ({
					...answer,
					attributeValueId: row.id,
					value: inLanguage(row, language, { entity: ItemAttributeValueTranslation, required: 'value' })
						.value,
					optionId: options.find(({ attributeValueId }) => attributeValueId === row.id)?.id
				}));
			return [...held, ...chosen];
		});
	}

	/**
	 * Sets what a variant is by the stated attributes, all of them or none. An attribute that is not stated keeps its
	 * value, and one stated without a value loses it.
	 *
	 * @throws BadRequestException When an attribute is stated twice, does not allow its value, or has a list the item
	 * has no option group for.
	 * @throws NotFoundException When the variant or an attribute is not of the caller's organization.
	 */
	public async setValues(variantId: ID, choices: VariantAttributeChoiceDTO[]): Promise<VariantAttributeValue[]> {
		const attributeIds = choices.map(({ attributeId }) => attributeId);
		if (new Set(attributeIds).size < attributeIds.length) {
			throw new BadRequestException('An attribute is stated more than once.');
		}

		const variant = await this.reachableVariant(variantId);
		const attributes = await this.attributesFor(variant, attributeIds);

		await this.typeOrmItemVariantAttributeRepository.manager.transaction(async (manager) => {
			const options: IOptionChange = { added: [], removed: [] };

			for (const choice of choices) {
				const attribute = attributes.get(choice.attributeId);
				if (attribute.kind === ItemAttributeKind.LIST) {
					const change = await this.chosenOption(manager, variant, attribute, choice);
					options.added.push(...change.added);
					options.removed.push(...change.removed);
				} else {
					await this.writeValue(manager, variant, attribute, choice);
				}
			}

			if (options.added.length || options.removed.length) {
				await manager
					.createQueryBuilder()
					.relation(ProductVariant, 'options')
					.of(variant.id)
					.addAndRemove(options.added, options.removed);
			}
		});

		return this.findByVariant(variantId);
	}

	/** Writes the number or the text of a variant, or removes the one it has when none is stated. */
	private async writeValue(
		manager: EntityManager,
		variant: ProductVariant,
		attribute: ItemAttribute,
		choice: VariantAttributeChoiceDTO
	): Promise<void> {
		if (choice.attributeValueId) {
			throw new BadRequestException(`"${attribute.name}" has no list of values.`);
		}

		const { tenantId, organizationId } = variant;
		const ofVariant = { variantId: variant.id, attributeId: attribute.id, tenantId };
		if (this.isCleared(choice)) {
			await manager.delete(ItemVariantAttribute, ofVariant);
			return;
		}

		const value = checkedAttributeValue(attribute, choice);
		const stored = await manager.findOne(ItemVariantAttribute, { where: ofVariant });
		if (stored) {
			await manager.update(ItemVariantAttribute, { id: stored.id }, value);
		} else {
			await manager.insert(ItemVariantAttribute, { ...ofVariant, organizationId, ...value });
		}
	}

	/** The option a variant gets for a value of a list attribute, and those of the same attribute it loses. */
	private async chosenOption(
		manager: EntityManager,
		variant: ProductVariant,
		attribute: ItemAttribute,
		choice: VariantAttributeChoiceDTO
	): Promise<IOptionChange> {
		if (!this.isCleared({ numericValue: choice.numericValue, textValue: choice.textValue })) {
			throw new BadRequestException(`"${attribute.name}" has a list of values: choose one of them.`);
		}

		const { tenantId, productId } = variant;
		const { attributeValueId } = choice;
		if (
			attributeValueId &&
			!(await manager.countBy(ItemAttributeValue, { id: attributeValueId, attributeId: attribute.id, tenantId }))
		) {
			throw new BadRequestException(`The chosen value is not one of the values of "${attribute.name}".`);
		}

		const group = await manager.findOne(ProductOptionGroup, {
			where: { productId, attributeId: attribute.id, tenantId },
			relations: { options: true }
		});
		if (!group && attributeValueId) {
			throw new BadRequestException(
				`The item has no option group for "${attribute.name}". Link one to the attribute first.`
			);
		}

		// A cleared value chooses no option, not one a person added to the group without a value.
		const chosen = attributeValueId
			? group.options.find((option) => option.attributeValueId === attributeValueId)
			: undefined;
		if (attributeValueId && !chosen) {
			throw new BadRequestException(`"${group.name}" has no option for the chosen value of "${attribute.name}".`);
		}

		const ofGroup = new Set(group?.options.map(({ id }) => id));
		const held = (await this.optionsOf(manager, variant.id)).filter(({ id }) => ofGroup.has(id));
		return {
			added: chosen && !held.some(({ id }) => id === chosen.id) ? [chosen.id] : [],
			removed: held.filter(({ id }) => id !== chosen?.id).map(({ id }) => id)
		};
	}

	private isCleared({
		numericValue,
		textValue,
		attributeValueId
	}: IAttributeValueInput & { attributeValueId?: ID }): boolean {
		return (
			!textValue?.trim() &&
			[numericValue, attributeValueId].every((value) => value === undefined || value === null)
		);
	}

	private async optionsOf(manager: EntityManager, variantId: ID): Promise<ProductOption[]> {
		const variant = await manager.findOne(ProductVariant, {
			select: { id: true },
			where: { id: variantId },
			relations: { options: true },
			loadEagerRelations: false
		});
		return (variant?.options ?? []) as ProductOption[];
	}

	private async optionsWithValue(manager: EntityManager, variantId: ID): Promise<ProductOption[]> {
		return (await this.optionsOf(manager, variantId)).filter(({ attributeValueId }) => !!attributeValueId);
	}

	/** The variant, when it is of the organization the caller works in. */
	private async reachableVariant(variantId: ID): Promise<ProductVariant> {
		const boundary = this.organizationBoundary();
		const variant = await this.typeOrmItemVariantAttributeRepository.manager.findOne(ProductVariant, {
			where: {
				id: variantId,
				tenantId: RequestContext.currentTenantId(),
				...(boundary ? { organizationId: boundary.organizationId ?? IsNull() } : {})
			},
			loadEagerRelations: false
		});
		if (!variant) {
			throw new NotFoundException('The variant was not found.');
		}
		return variant;
	}

	private async attributeFor(owner: TenantOrganizationBaseEntity, attributeId: ID): Promise<ItemAttribute> {
		return (await this.attributesFor(owner, [attributeId])).get(attributeId);
	}

	/** The attributes, which have to be of the same organization as the variant they describe. */
	private async attributesFor(
		{ tenantId, organizationId }: TenantOrganizationBaseEntity,
		attributeIds: ID[]
	): Promise<Map<ID, ItemAttribute>> {
		const attributes = await this.typeOrmItemVariantAttributeRepository.manager.find(ItemAttribute, {
			where: { id: In(attributeIds), tenantId, organizationId },
			loadEagerRelations: false
		});
		if (attributes.length < attributeIds.length) {
			throw new NotFoundException('The attribute was not found.');
		}
		return new Map(attributes.map((attribute) => [attribute.id, attribute]));
	}

	private async assertNoValue(variantId: ID, attribute: ItemAttribute, exceptId?: ID): Promise<void> {
		const { success, record } = await this.findOneOrFailByWhereOptions({
			variantId,
			attributeId: attribute.id
		} as FindOptionsWhere<ItemVariantAttribute>);
		if (success && record.id !== exceptId) {
			throw new BadRequestException(`The variant already has a value of "${attribute.name}". Change that one.`);
		}
	}
}
