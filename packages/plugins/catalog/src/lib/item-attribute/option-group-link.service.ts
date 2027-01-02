import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { EntityManager, In, IsNull } from 'typeorm';
import { ID, IPagination } from '@gauzy/contracts';
import {
	ProductOption,
	ProductOptionGroup,
	ProductOptionTranslation,
	ProductVariant,
	RequestContext
} from '@gauzy/core';
import { chunks } from '@gauzy/utils';
import { ItemAttributeValue } from '../item-attribute-value/item-attribute-value.entity';
import { ItemAttributeKind } from '../item-master.types';
import { namesInMessage } from '../shared/organization-record.rules';
import { ItemAttribute } from './item-attribute.entity';
import { isTheValue, wordsOfOption } from './option-value.rules';
import { TypeOrmItemAttributeRepository } from './repository/type-orm-item-attribute.repository';

/** How many groups or options one statement names. */
const BATCH = 500;

/** The options that are values of an attribute, or one value of it. */
type LinkedOptions = { attributeId: ID } | { attributeValueId: ID };

/** Rows that get the same members in one statement. */
class SameChange<T extends object> {
	private readonly byMembers = new Map<string, { members: T; ids: ID[] }>();

	public add(id: ID, members: T): void {
		const key = JSON.stringify(members);
		const change = this.byMembers.get(key) ?? { members, ids: [] };
		change.ids.push(id);
		this.byMembers.set(key, change);
	}

	/** Each set of members, with the rows that get it in batches. */
	public *batches(): Generator<{ members: T; ids: ID[] }> {
		for (const { members, ids } of this.byMembers.values()) {
			for (const batch of chunks(ids, BATCH)) {
				yield { members, ids: batch };
			}
		}
	}
}

/**
 * The link between an item's option group and an attribute of the organization.
 *
 * An option group that is not linked keeps its own options, as every group did before attributes. Once it is linked,
 * its options are the values of the attribute: a value that is added, renamed or removed is added, renamed or removed
 * in every linked group. An option some variant has is never removed, because the variant would lose what it is.
 *
 * The option tables belong to the platform and their rows are written in sets, so everything here goes through one
 * TypeORM manager, which runs under both ORMs.
 */
@Injectable()
export class OptionGroupLinkService {
	constructor(private readonly typeOrmItemAttributeRepository: TypeOrmItemAttributeRepository) {}

	/** The option groups that follow an attribute: `take` of them, from the row `skip` on, retired ones on request. */
	public async groupsOf(
		attribute: ItemAttribute,
		{ take = 100, skip = 0, withDeleted }: { take?: number; skip?: number; withDeleted?: boolean } = {}
	): Promise<IPagination<ProductOptionGroup>> {
		const [items, total] = await this.manager.findAndCount(ProductOptionGroup, {
			where: { attributeId: attribute.id, tenantId: RequestContext.currentTenantId() },
			loadEagerRelations: false,
			order: { name: 'ASC', id: 'ASC' },
			take,
			skip,
			withDeleted: Boolean(withDeleted)
		});
		return { items, total };
	}

	/**
	 * Makes the options of a group follow the values of a list attribute.
	 *
	 * The options the group has are matched to the values by name, or by code and abbreviation, and the variants that
	 * have them keep them. Values without an option get one.
	 *
	 * @returns The group with its options.
	 * @throws BadRequestException When the attribute has no list, the group follows another attribute, the item
	 * already has a group for this one, or an option is not a value of the attribute.
	 * @throws NotFoundException When the organization has no such option group.
	 */
	public async link(attribute: ItemAttribute, groupId: ID): Promise<ProductOptionGroup> {
		if (attribute.kind !== ItemAttributeKind.LIST) {
			throw new BadRequestException(`"${attribute.name}" has no list of values an option group could follow.`);
		}

		const group = await this.groupOfOrganization(attribute, groupId);
		if (group.attributeId && group.attributeId !== attribute.id) {
			throw new BadRequestException(`"${group.name}" follows another attribute. Unlink it first.`);
		}

		const values = await this.liveValuesOf(attribute);
		await this.manager.transaction(async (manager) => {
			const other = await manager.findOne(ProductOptionGroup, {
				where: { productId: group.productId, attributeId: attribute.id, tenantId: group.tenantId },
				loadEagerRelations: false
			});
			if (other && other.id !== group.id) {
				throw new BadRequestException(`"${other.name}" of this item follows "${attribute.name}" already.`);
			}
			if (!group.attributeId) {
				await this.assertOptionsAreValues(manager, group, attribute, values);
			}

			await manager.update(ProductOptionGroup, { id: group.id }, { attributeId: attribute.id });
			await this.writeOptions(manager, [group], values);
		});

		return this.manager.findOne(ProductOptionGroup, { where: { id: group.id } });
	}

	/**
	 * Lets a group keep its options as its own from now on.
	 *
	 * @returns The group with its options.
	 * @throws NotFoundException When no such group follows the attribute.
	 */
	public async unlink(attribute: ItemAttribute, groupId: ID): Promise<ProductOptionGroup> {
		const group = await this.groupOfOrganization(attribute, groupId);
		if (group.attributeId !== attribute.id) {
			throw new NotFoundException(`"${group.name}" does not follow "${attribute.name}".`);
		}

		await this.manager.transaction(async (manager) => {
			await manager.update(ProductOption, { groupId: group.id }, { attributeValueId: null });
			await manager.update(ProductOptionGroup, { id: group.id }, { attributeId: null });
		});

		return this.manager.findOne(ProductOptionGroup, { where: { id: group.id } });
	}

	/** Writes a value that was added, changed or restored into every group that follows its attribute. */
	public async followValue(value: ItemAttributeValue): Promise<void> {
		const groups = await this.manager.find(ProductOptionGroup, {
			where: { attributeId: value.attributeId, tenantId: value.tenantId },
			loadEagerRelations: false
		});

		for (const batch of chunks(groups, BATCH)) {
			await this.manager.transaction((manager) => this.writeOptions(manager, batch, [value]));
		}
	}

	/** Takes a value that is gone out of every group that follows its attribute, except where a variant has it. */
	public async dropValue(value: ItemAttributeValue): Promise<void> {
		const options = await this.manager.find(ProductOption, {
			select: { id: true },
			where: { attributeValueId: value.id, tenantId: value.tenantId },
			loadEagerRelations: false
		});
		const used = new Set(await this.optionsOfVariants(value));
		const unused = options.map(({ id }) => id).filter((id) => !used.has(id));

		for (const ids of chunks(unused, BATCH)) {
			await this.manager.transaction(async (manager) => {
				await manager.delete(ProductOptionTranslation, { referenceId: In(ids) });
				await manager.delete(ProductOption, { id: In(ids) });
			});
		}
	}

	/** Lets every group of an attribute about to be deleted keep its options as its own. */
	public async releaseAttribute(attributeId: ID): Promise<void> {
		const tenantId = RequestContext.currentTenantId();
		const values = await this.manager.find(ItemAttributeValue, {
			select: { id: true },
			where: { attributeId, tenantId },
			withDeleted: true,
			loadEagerRelations: false
		});

		await this.manager.transaction(async (manager) => {
			for (const batch of chunks(values, BATCH)) {
				const attributeValueId = In(batch.map(({ id }) => id));
				await manager.update(ProductOption, { attributeValueId, tenantId }, { attributeValueId: null });
			}
			await manager.update(ProductOptionGroup, { attributeId, tenantId }, { attributeId: null });
		});
	}

	/** How many variants, archived ones included, have a value of an attribute, or one value of it. */
	public async countVariantsWith(linked: LinkedOptions): Promise<number> {
		return this.variantsWith(linked).getCount();
	}

	private get manager(): EntityManager {
		return this.typeOrmItemAttributeRepository.manager;
	}

	/** The group, when its item is of the attribute's organization: a group itself may be stored without one. */
	private async groupOfOrganization(attribute: ItemAttribute, groupId: ID): Promise<ProductOptionGroup> {
		const group = await this.manager.findOne(ProductOptionGroup, {
			where: {
				id: groupId,
				tenantId: attribute.tenantId,
				product: { tenantId: attribute.tenantId, organizationId: attribute.organizationId }
			},
			loadEagerRelations: false
		});
		if (!group) {
			throw new NotFoundException('The option group was not found.');
		}
		return group;
	}

	private liveValuesOf(attribute: ItemAttribute): Promise<ItemAttributeValue[]> {
		return this.manager.find(ItemAttributeValue, {
			where: { attributeId: attribute.id, tenantId: attribute.tenantId },
			order: { position: 'ASC', value: 'ASC' }
		});
	}

	/** Refuses options that are no value of the attribute, and two options that are the same one. */
	private async assertOptionsAreValues(
		manager: EntityManager,
		group: ProductOptionGroup,
		attribute: ItemAttribute,
		values: ItemAttributeValue[]
	): Promise<void> {
		const options = await manager.find(ProductOption, { where: { groupId: group.id }, loadEagerRelations: false });
		const unknown = options.filter((option) => !values.some((value) => isTheValue(option, value)));
		if (unknown.length) {
			throw new BadRequestException(
				`These options are not values of "${attribute.name}": ` +
					`${namesInMessage(unknown.map(({ name }) => name))}. Add the values first, or rename the options.`
			);
		}

		const repeated = values.filter((value) => options.filter((option) => isTheValue(option, value)).length > 1);
		if (repeated.length) {
			throw new BadRequestException(
				`"${group.name}" has more than one option for ${namesInMessage(repeated.map(({ value }) => value))}.`
			);
		}
	}

	/** Gives every group one option per value, reusing the option that already is the value. */
	private async writeOptions(
		manager: EntityManager,
		groups: ProductOptionGroup[],
		values: ItemAttributeValue[]
	): Promise<void> {
		if (!groups.length || !values.length) {
			return;
		}

		const optionsOfGroup = await this.optionsToWrite(manager, groups, values);
		const added: Array<Partial<ProductOption>> = [];
		const addedWords: Array<Partial<ProductOptionTranslation>> = [];
		const removedWords: ID[] = [];
		const changed = new SameChange<Partial<ProductOption>>();
		const changedWords = new SameChange<Partial<ProductOptionTranslation>>();

		for (const group of groups) {
			const options = optionsOfGroup.get(group.id) ?? [];
			for (const value of values) {
				const option =
					options.find(({ attributeValueId }) => attributeValueId === value.id) ??
					options.find((candidate) => !candidate.attributeValueId && isTheValue(candidate, value));
				const { tenantId, organizationId } = group;
				const id = option?.id ?? randomUUID();
				const members = {
					name: value.value,
					code: value.abbreviation ?? option?.code ?? null,
					attributeValueId: value.id
				};

				if (!option) {
					added.push({ id, ...members, groupId: group.id, tenantId, organizationId });
				} else if (Object.entries(members).some(([member, text]) => (option[member] ?? null) !== text)) {
					changed.add(id, members);
				}

				const words = wordsOfOption(value, option);
				for (const translation of (option?.translations ?? []) as ProductOptionTranslation[]) {
					const name = words.get(translation.languageCode);
					words.delete(translation.languageCode);
					if (name === undefined) {
						removedWords.push(translation.id);
					} else if (name !== translation.name) {
						changedWords.add(translation.id, { name });
					}
				}
				for (const [languageCode, name] of words) {
					addedWords.push({ languageCode, name, referenceId: id, tenantId, organizationId });
				}
			}
		}

		for (const { members, ids } of changed.batches()) {
			await manager.update(ProductOption, { id: In(ids) }, members);
		}
		for (const batch of chunks(added, BATCH)) {
			await manager.insert(ProductOption, batch);
		}
		for (const batch of chunks(removedWords, BATCH)) {
			await manager.delete(ProductOptionTranslation, { id: In(batch) });
		}
		for (const { members, ids } of changedWords.batches()) {
			await manager.update(ProductOptionTranslation, { id: In(ids) }, members);
		}
		for (const batch of chunks(addedWords, BATCH)) {
			await manager.insert(ProductOptionTranslation, batch);
		}
	}

	/** The options of each group that are one of the values, or a person's own. */
	private async optionsToWrite(
		manager: EntityManager,
		groups: ProductOptionGroup[],
		values: ItemAttributeValue[]
	): Promise<Map<ID, ProductOption[]>> {
		const groupId = In(groups.map(({ id }) => id));
		const options = await manager.find(ProductOption, {
			where: [
				{ groupId, attributeValueId: IsNull() },
				...chunks(values, BATCH).map((batch) => ({ groupId, attributeValueId: In(batch.map(({ id }) => id)) }))
			]
		});

		const byGroup = new Map<ID, ProductOption[]>(groups.map(({ id }) => [id, []]));
		for (const option of options) {
			byGroup.get(option.groupId).push(option);
		}
		return byGroup;
	}

	private async optionsOfVariants(value: ItemAttributeValue): Promise<ID[]> {
		const rows: Array<{ optionId: ID }> = await this.variantsWith({ attributeValueId: value.id })
			.select('option.id', 'optionId')
			.distinct(true)
			.getRawMany();
		return rows.map(({ optionId }) => optionId);
	}

	private variantsWith(linked: LinkedOptions) {
		const query = this.manager
			.createQueryBuilder(ProductVariant, 'variant')
			.withDeleted()
			.innerJoin('variant.options', 'option')
			.where('variant.tenantId = :tenantId', { tenantId: RequestContext.currentTenantId() });

		return 'attributeId' in linked
			? query
					.innerJoin(ItemAttributeValue, 'value', 'value.id = option.attributeValueId')
					.andWhere('value.attributeId = :attributeId', linked)
			: query.andWhere('option.attributeValueId = :attributeValueId', linked);
	}
}
