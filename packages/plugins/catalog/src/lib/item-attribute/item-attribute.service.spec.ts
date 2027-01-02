/**
 * The attributes of an organization, their values, what variants are by them and the option groups that follow them,
 * through the real services, on a real SQLite database.
 *
 * `item-master.mikro-orm.spec.ts` runs the same cases on MikroORM.
 */
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { In } from 'typeorm';
import { ProductOption, ProductOptionGroup, ProductOptionTranslation } from '@gauzy/core';
import { ItemAttributeValueTranslation } from '../item-attribute-value/item-attribute-value-translation.entity';
import { ItemAttributeValue } from '../item-attribute-value/item-attribute-value.entity';
import { ItemAttributeValueService } from '../item-attribute-value/item-attribute-value.service';
import { ItemAttributeKind } from '../item-master.types';
import { ItemVariantAttribute } from '../item-variant-attribute/item-variant-attribute.entity';
import { ItemVariantAttributeService } from '../item-variant-attribute/item-variant-attribute.service';
import { ICaller, ItemMasterDatabase, OPEN_TIMEOUT, signIn } from '../testing/item-master-database';
import { ItemAttribute } from './item-attribute.entity';
import { ItemAttributeService } from './item-attribute.service';
import { OptionGroupLinkService } from './option-group-link.service';

const TENANT = '10000000-0000-4000-8000-000000000001';
const OTHER_TENANT = '10000000-0000-4000-8000-000000000002';
const ORGANIZATION = '20000000-0000-4000-8000-000000000001';
const SISTER_ORGANIZATION = '20000000-0000-4000-8000-000000000002';
const FOREIGN_ORGANIZATION = '20000000-0000-4000-8000-000000000003';

describe('ItemAttributeService', () => {
	let database: ItemMasterDatabase;
	let attributes: ItemAttributeService;
	let values: ItemAttributeValueService;
	let links: OptionGroupLinkService;
	let variantAttributes: ItemVariantAttributeService;
	let caller: ICaller;
	let sister: ICaller;
	let stranger: ICaller;

	beforeAll(async () => {
		database = await ItemMasterDatabase.open();
	}, OPEN_TIMEOUT);

	beforeEach(async () => {
		await database.clear();
		caller = await database.addOrganization(TENANT, ORGANIZATION);
		sister = await database.addOrganization(TENANT, SISTER_ORGANIZATION);
		stranger = await database.addOrganization(OTHER_TENANT, FOREIGN_ORGANIZATION);
		({ attributes, values, links, variantAttributes } = database.attributeServices());
		signIn(caller);
	});

	afterEach(() => jest.restoreAllMocks());

	afterAll(() => database.close());

	/** A list attribute with its values, in the order they are named. */
	async function addList(code: string, ...words: string[]): Promise<{ id: string; valueIds: string[] }> {
		const { id } = await attributes.create({ code, name: code, kind: ItemAttributeKind.LIST });
		const valueIds: string[] = [];
		for (const value of words) {
			valueIds.push((await values.createOf(id, { value })).id);
		}
		return { id, valueIds };
	}

	function addWidth(range: object = { rangeMin: 0.5, rangeMax: 2, rangeStep: 0.1 }): Promise<ItemAttribute> {
		return attributes.create({ code: 'WIDTH', name: 'Width', kind: ItemAttributeKind.RANGE, ...range });
	}

	async function addVariant(owner: ICaller = caller): Promise<string> {
		return database.addVariant(owner, await database.addProduct(owner));
	}

	async function link(attributeId: string, groupId: string): Promise<ProductOptionGroup> {
		return links.link(await attributes.findOneByIdString(attributeId), groupId);
	}

	async function optionNames(groupId: string): Promise<string[]> {
		return (await database.optionsOf(groupId)).map(({ name }) => name);
	}

	/** The names of the options of a group in every language, as "language: name". */
	async function optionWords(groupId: string): Promise<string[]> {
		const options = await database.optionsOf(groupId);
		return options
			.flatMap(({ translations }) => translations as ProductOptionTranslation[])
			.map(({ languageCode, name }) => `${languageCode}: ${name}`)
			.sort();
	}

	describe('an attribute', () => {
		it('is created in the organization of the caller, with its range', async () => {
			const { id } = await addWidth();

			expect(await database.dataSource.manager.findOneBy(ItemAttribute, { id })).toMatchObject({
				tenantId: TENANT,
				organizationId: ORGANIZATION,
				code: 'WIDTH',
				name: 'Width',
				kind: ItemAttributeKind.RANGE,
				rangeMin: 0.5,
				rangeMax: 2,
				rangeStep: 0.1,
				position: 0
			});
		});

		it('has a code no other attribute of the organization has', async () => {
			await addList('COLOR');

			await expect(addList('COLOR')).rejects.toThrow(
				new BadRequestException('"COLOR" is already the code of another attribute of this organization.')
			);
			signIn(sister);
			await expect(addList('COLOR')).resolves.toBeDefined();
		});

		it('is hidden from another organization and from another tenant, with its values', async () => {
			const { id, valueIds } = await addList('COLOR', 'Red');

			for (const other of [sister, stranger]) {
				signIn(other);
				await expect(attributes.findOneInLanguage(id)).rejects.toBeInstanceOf(NotFoundException);
				await expect(attributes.findAll()).resolves.toEqual({ items: [], total: 0 });
				await expect(attributes.update(id, { name: 'Mine' })).rejects.toBeInstanceOf(NotFoundException);
				await expect(values.findAllOf(id)).rejects.toBeInstanceOf(NotFoundException);
				await expect(values.createOf(id, { value: 'Blue' })).rejects.toBeInstanceOf(NotFoundException);
				await expect(values.updateOf(id, valueIds[0], { value: 'Blue' })).rejects.toBeInstanceOf(
					NotFoundException
				);
				await expect(values.deleteOf(id, valueIds[0])).rejects.toBeInstanceOf(NotFoundException);
			}

			expect(await database.dataSource.manager.findOneBy(ItemAttribute, { id })).toMatchObject({ name: 'COLOR' });
			expect(await database.dataSource.manager.countBy(ItemAttributeValue, { value: 'Red' })).toBe(1);
		});

		it.each([
			['no maximum', { rangeMin: 1 }, 'A range attribute needs a minimum and a maximum.'],
			['swapped bounds', { rangeMin: 3, rangeMax: 1 }, 'The minimum of the range is above its maximum.'],
			[
				'a step of zero',
				{ rangeMin: 1, rangeMax: 3, rangeStep: 0 },
				'The step of the range has to be above zero.'
			]
		])('is refused with %s', async (_case, range, message) => {
			await expect(addWidth(range)).rejects.toThrow(new BadRequestException(message));
		});

		it('has a range only when it is a range attribute', async () => {
			await expect(
				attributes.create({
					code: 'NOTE',
					name: 'Note',
					kind: ItemAttributeKind.TEXT,
					rangeMin: 1,
					rangeMax: 2
				})
			).rejects.toBeInstanceOf(BadRequestException);
		});

		it('keeps its kind while it has values, and can change it before', async () => {
			const { id } = await addList('COLOR');
			await expect(attributes.update(id, { kind: ItemAttributeKind.TEXT })).resolves.toMatchObject({
				kind: ItemAttributeKind.TEXT
			});

			const { id: sizeId } = await addList('SIZE', 'S');
			await expect(attributes.update(sizeId, { kind: ItemAttributeKind.TEXT })).rejects.toBeInstanceOf(
				BadRequestException
			);
		});

		it('keeps a range that allows the numbers variants have', async () => {
			const { id } = await addWidth();
			await variantAttributes.create({ variantId: await addVariant(), attributeId: id, numericValue: 1.2 });

			await expect(attributes.update(id, { rangeMax: 1 })).rejects.toThrow(
				new BadRequestException('Variants have numbers the new range of "Width" does not allow: 1.2.')
			);
			await expect(attributes.update(id, { rangeMax: 1.5 })).resolves.toMatchObject({ rangeMax: 1.5 });
		});

		it('is read in the asked language with its values, and in the default one where a word is missing', async () => {
			const { id } = await attributes.create({
				code: 'COLOR',
				name: 'Color',
				kind: ItemAttributeKind.LIST,
				translations: [{ languageCode: 'fr', name: 'Color (fr)' }]
			});
			await values.createOf(id, { value: 'Red', translations: [{ languageCode: 'fr', value: 'Red (fr)' }] });
			await values.createOf(id, { value: 'Blue' });

			await expect(attributes.findOneInLanguage(id, 'fr')).resolves.toMatchObject({ name: 'Color (fr)' });
			await expect(attributes.findOneInLanguage(id, 'de')).resolves.toMatchObject({ name: 'Color' });
			const page = await attributes.findAll({ language: 'fr', relations: { values: true } } as never);
			expect(page.items[0].values.map(({ value }) => value).sort()).toEqual(['Blue', 'Red (fr)']);
		});

		it('stays while a variant has a value of it', async () => {
			const { id: widthId } = await addWidth();
			await variantAttributes.create({ variantId: await addVariant(), attributeId: widthId, numericValue: 1 });
			const refusal = new BadRequestException('1 variant(s) have a value of "Width".');
			await expect(attributes.delete(widthId)).rejects.toThrow(refusal);
			await expect(attributes.softRemove(widthId)).rejects.toThrow(refusal);

			const { id: colorId } = await addList('COLOR', 'Red', 'Blue');
			const productId = await database.addProduct(caller);
			const groupId = await database.addOptionGroup(caller, productId, 'Color', ['Red']);
			await link(colorId, groupId);
			await database.chooseOptions(await database.addVariant(caller, productId), groupId, ['Red']);
			await expect(attributes.delete(colorId)).rejects.toBeInstanceOf(BadRequestException);
			await expect(attributes.softRemove(colorId)).rejects.toBeInstanceOf(BadRequestException);
		});

		it('is deleted with its values, and leaves the options of the groups that followed it', async () => {
			const { id } = await addList('COLOR', 'Red', 'Blue');
			const groupId = await database.addOptionGroup(caller, await database.addProduct(caller), 'Color', ['Red']);
			await link(id, groupId);

			await expect(attributes.delete(id)).resolves.toMatchObject({ affected: 1 });

			const { manager } = database.dataSource;
			expect(await manager.count(ItemAttributeValue, { withDeleted: true })).toBe(0);
			expect(await manager.findOneBy(ProductOptionGroup, { id: groupId })).toMatchObject({ attributeId: null });
			expect(
				(await database.optionsOf(groupId)).map(({ name, attributeValueId }) => [name, attributeValueId])
			).toEqual([
				['Blue', null],
				['Red', null]
			]);
		});

		it('comes back with its translations after it was retired', async () => {
			const { id } = await attributes.create({
				code: 'COLOR',
				name: 'Color',
				kind: ItemAttributeKind.LIST,
				translations: [{ languageCode: 'fr', name: 'Color (fr)' }]
			});

			await attributes.softRemove(id);
			await expect(attributes.findOneInLanguage(id)).rejects.toBeInstanceOf(NotFoundException);
			await attributes.softRecover(id);
			await expect(attributes.findOneInLanguage(id, 'fr')).resolves.toMatchObject({ name: 'Color (fr)' });
		});
	});

	describe('the values of a list attribute', () => {
		it('are in the organization of the attribute, in their order', async () => {
			const { id } = await addList('SIZE', 'S', 'M');
			await values.createOf(id, { value: 'XS', position: 0, abbreviation: 'X' });

			const { items, total } = await values.findAllOf(id);
			expect(total).toBe(3);
			expect(items.map(({ value, position }) => [value, position])).toEqual([
				['S', 0],
				['XS', 0],
				['M', 1]
			]);
			expect(items.every(({ organizationId }) => organizationId === ORGANIZATION)).toBe(true);
		});

		it('are read in the asked language, or in the default one', async () => {
			const { id } = await addList('COLOR', 'Blue');
			const red = await values.createOf(id, {
				value: 'Red',
				translations: [{ languageCode: 'fr', value: 'Red (fr)' }]
			});

			await expect(values.findOneOf(id, red.id, 'fr')).resolves.toMatchObject({ value: 'Red (fr)' });
			await expect(values.findOneOf(id, red.id, 'de')).resolves.toMatchObject({ value: 'Red' });
			const { items } = await values.findAllOf(id, { language: 'fr' });
			expect(items.map(({ value }) => value)).toEqual(['Blue', 'Red (fr)']);
		});

		it('are distinct, by the value and by the abbreviation', async () => {
			const { id, valueIds } = await addList('COLOR', 'Red');
			await values.updateOf(id, valueIds[0], { abbreviation: 'R' });

			await expect(values.createOf(id, { value: 'Red' })).rejects.toThrow(
				new BadRequestException('"COLOR" already has the value "Red".')
			);
			await expect(values.createOf(id, { value: 'Rust', abbreviation: 'R' })).rejects.toThrow(
				new BadRequestException('"COLOR" already has the abbreviation "R".')
			);
			const { id: otherId } = await addList('TRIM');
			await expect(values.createOf(otherId, { value: 'Red', abbreviation: 'R' })).resolves.toBeDefined();
		});

		it('belong to a list attribute only', async () => {
			const { id } = await addWidth();

			await expect(values.createOf(id, { value: '1' })).rejects.toThrow(
				new BadRequestException('"Width" has no list of values.')
			);
		});

		it('are not found under another attribute', async () => {
			const color = await addList('COLOR', 'Red');
			const size = await addList('SIZE', 'S');
			const [redId] = color.valueIds;

			await expect(values.findOneOf(size.id, redId)).rejects.toBeInstanceOf(NotFoundException);
			await expect(values.updateOf(size.id, redId, { value: 'M' })).rejects.toBeInstanceOf(NotFoundException);
			await expect(values.softRemoveOf(size.id, redId)).rejects.toBeInstanceOf(NotFoundException);
			await expect(values.deleteOf(size.id, redId)).rejects.toBeInstanceOf(NotFoundException);
			const { items } = await values.findAllOf(size.id, { where: { attributeId: color.id } });
			expect(items.map(({ value }) => value)).toEqual(['S']);
		});

		it('are deleted with their translations, and restored with them after they were retired', async () => {
			const { id } = await addList('COLOR');
			const input = { value: 'Red', translations: [{ languageCode: 'fr', value: 'Red (fr)' }] };
			const red = await values.createOf(id, input);
			const { manager } = database.dataSource;
			await expect(
				manager.findOneBy(ItemAttributeValueTranslation, { referenceId: red.id })
			).resolves.toMatchObject({ tenantId: TENANT, organizationId: ORGANIZATION });

			await values.softRemoveOf(id, red.id);
			await expect(values.findOneOf(id, red.id)).rejects.toBeInstanceOf(NotFoundException);
			await values.softRecoverOf(id, red.id);
			await expect(values.findOneOf(id, red.id, 'fr')).resolves.toMatchObject({ value: 'Red (fr)' });

			await values.softRemoveOf(id, red.id);
			await values.createOf(id, input);
			await expect(values.softRecoverOf(id, red.id)).rejects.toBeInstanceOf(BadRequestException);

			await expect(values.deleteOf(id, red.id)).resolves.toMatchObject({ affected: 1 });
			expect(await database.dataSource.manager.count(ItemAttributeValueTranslation, { withDeleted: true })).toBe(
				1
			);
		});
	});

	describe('the value of a variant', () => {
		it.each([0.5, 0.7, 1.1, 2])('can be %d in a range of 0.5 to 2 in steps of 0.1', async (numericValue) => {
			const { id: attributeId } = await addWidth();
			const variantId = await addVariant();

			await expect(variantAttributes.create({ variantId, attributeId, numericValue })).resolves.toMatchObject({
				numericValue,
				textValue: null,
				organizationId: ORGANIZATION,
				tenantId: TENANT
			});
		});

		it.each([
			[0.4, '"Width": 0.4 is not between 0.5 and 2.'],
			[2.1, '"Width": 2.1 is not between 0.5 and 2.'],
			[0.55, '"Width": 0.55 is not a step of 0.1 from 0.5.']
		])('cannot be %d there', async (numericValue, message) => {
			const { id: attributeId } = await addWidth();
			const variantId = await addVariant();
			const refusal = new BadRequestException(message);

			await expect(variantAttributes.create({ variantId, attributeId, numericValue })).rejects.toThrow(refusal);
			await expect(variantAttributes.setValues(variantId, [{ attributeId, numericValue }])).rejects.toThrow(
				refusal
			);
			const { id } = await variantAttributes.create({ variantId, attributeId, numericValue: 1 });
			await expect(variantAttributes.update(id, { numericValue })).rejects.toThrow(refusal);
			await expect(variantAttributes.findOneByIdString(id)).resolves.toMatchObject({ numericValue: 1 });
		});

		it('is a text for a text attribute, and a choice for a list attribute', async () => {
			const variantId = await addVariant();
			const { id: noteId } = await attributes.create({
				code: 'NOTE',
				name: 'Note',
				kind: ItemAttributeKind.TEXT
			});
			const { id: colorId } = await addList('COLOR', 'Red');

			await expect(
				variantAttributes.create({ variantId, attributeId: noteId, textValue: ' Hand made ' })
			).resolves.toMatchObject({ textValue: 'Hand made', numericValue: null });
			await expect(
				variantAttributes.create({ variantId, attributeId: noteId, numericValue: 1 })
			).rejects.toBeInstanceOf(BadRequestException);
			await expect(
				variantAttributes.create({ variantId, attributeId: colorId, textValue: 'Red' })
			).rejects.toBeInstanceOf(BadRequestException);
		});

		it('is held once per attribute, also after a retired one is restored', async () => {
			const { id: attributeId } = await addWidth();
			const variantId = await addVariant();
			const { id } = await variantAttributes.create({ variantId, attributeId, numericValue: 1 });

			await expect(variantAttributes.create({ variantId, attributeId, numericValue: 2 })).rejects.toThrow(
				new BadRequestException('The variant already has a value of "Width". Change that one.')
			);

			await variantAttributes.softRemove(id);
			await variantAttributes.create({ variantId, attributeId, numericValue: 2 });
			await expect(variantAttributes.softRecover(id)).rejects.toBeInstanceOf(BadRequestException);
		});

		it('is restored when it is still allowed', async () => {
			const { id: attributeId } = await addWidth();
			const { id } = await variantAttributes.create({
				variantId: await addVariant(),
				attributeId,
				numericValue: 1.5
			});

			await variantAttributes.softRemove(id);
			await expect(variantAttributes.softRecover(id)).resolves.toMatchObject({ numericValue: 1.5 });

			await variantAttributes.softRemove(id);
			await attributes.update(attributeId, { rangeMax: 1 });
			await expect(variantAttributes.softRecover(id)).rejects.toBeInstanceOf(BadRequestException);
		});

		it('needs a variant and an attribute of the same organization', async () => {
			const { id: attributeId } = await addWidth();
			for (const other of [sister, stranger]) {
				const variantId = await addVariant(other);
				await expect(
					variantAttributes.create({ variantId, attributeId, numericValue: 1 })
				).rejects.toBeInstanceOf(NotFoundException);
				await expect(variantAttributes.findByVariant(variantId)).rejects.toBeInstanceOf(NotFoundException);
			}

			signIn({ ...caller, isTenantAdmin: true });
			await expect(
				variantAttributes.create({ variantId: await addVariant(sister), attributeId, numericValue: 1 })
			).rejects.toThrow(new NotFoundException('The attribute was not found.'));
			expect(await database.dataSource.manager.count(ItemVariantAttribute)).toBe(0);
		});
	});

	describe('an option group', () => {
		it('follows the values of the attribute it is linked to', async () => {
			const { id, valueIds } = await addList('COLOR', 'Red', 'Blue');
			const productId = await database.addProduct(caller);
			const groupId = await database.addOptionGroup(caller, productId, 'Color', ['red']);
			const [before] = await database.optionsOf(groupId);

			await link(id, groupId);
			expect(await optionNames(groupId)).toEqual(['Blue', 'Red']);
			const red = (await database.optionsOf(groupId)).find(({ name }) => name === 'Red');
			expect(red).toMatchObject({ id: before.id, attributeValueId: valueIds[0] });

			await values.createOf(id, {
				value: 'Green',
				abbreviation: 'G',
				translations: [{ languageCode: 'fr', value: 'Green (fr)' }]
			});
			await values.updateOf(id, valueIds[0], { value: 'Dark red' });
			await values.deleteOf(id, valueIds[1]);

			expect(await optionNames(groupId)).toEqual(['Dark red', 'Green']);
			expect(await optionWords(groupId)).toEqual(['en: Dark red', 'en: Green', 'fr: Green (fr)']);
			expect((await database.optionsOf(groupId))[1]).toMatchObject({ code: 'G', tenantId: TENANT });
		});

		it('gets no second set of options when it is linked again', async () => {
			const { id } = await addList('COLOR', 'Red', 'Blue');
			const groupId = await database.addOptionGroup(caller, await database.addProduct(caller), 'Color', []);

			await link(id, groupId);
			await link(id, groupId);

			expect(await optionNames(groupId)).toEqual(['Blue', 'Red']);
			await expect(links.groupsOf(await attributes.findOneByIdString(id))).resolves.toMatchObject({
				total: 1,
				items: [{ id: groupId }]
			});
		});

		it('is listed with the others that follow the attribute, from any row, a retired one on request', async () => {
			const { id } = await addList('COLOR');
			const attribute = await attributes.findOneByIdString(id);
			const groupIds: string[] = [];
			for (const name of ['A', 'B', 'C']) {
				groupIds.push(await database.addOptionGroup(caller, await database.addProduct(caller), name, []));
			}
			const { manager } = database.dataSource;
			await manager.update(ProductOptionGroup, { id: In(groupIds) }, { attributeId: id });
			await manager.softDelete(ProductOptionGroup, { id: groupIds[2] });

			const second = await links.groupsOf(attribute, { take: 2, skip: 1 });
			expect(second.total).toBe(2);
			expect(second.items.map((group) => group.id)).toEqual([groupIds[1]]);

			const all = await links.groupsOf(attribute, { withDeleted: true });
			expect(all.items.map((group) => group.id)).toEqual(groupIds);
		});

		it('is not linked while it has an option that is no value of the attribute', async () => {
			const { id } = await addList('COLOR', 'Red');
			const groupId = await database.addOptionGroup(caller, await database.addProduct(caller), 'Color', [
				'Red',
				'Plaid'
			]);

			await expect(link(id, groupId)).rejects.toThrow(/not values of "COLOR": "Plaid"/);

			expect(await optionNames(groupId)).toEqual(['Plaid', 'Red']);
			expect(await database.dataSource.manager.findOneBy(ProductOptionGroup, { id: groupId })).toMatchObject({
				attributeId: null
			});
		});

		it('is the only one of its item for the attribute, and follows one attribute', async () => {
			const { id: colorId } = await addList('COLOR', 'Red');
			const { id: trimId } = await addList('TRIM', 'Red');
			const productId = await database.addProduct(caller);
			const groupId = await database.addOptionGroup(caller, productId, 'Color', ['Red']);
			const secondId = await database.addOptionGroup(caller, productId, 'Trim', ['Red']);
			await link(colorId, groupId);

			await expect(link(colorId, secondId)).rejects.toBeInstanceOf(BadRequestException);
			await expect(link(trimId, groupId)).rejects.toBeInstanceOf(BadRequestException);
			await expect(link(trimId, secondId)).resolves.toMatchObject({ attributeId: trimId });
		});

		it('cannot follow a range, nor be the group of an item of another organization', async () => {
			const { id: widthId } = await addWidth();
			const { id: colorId } = await addList('COLOR', 'Red');
			const groupId = await database.addOptionGroup(caller, await database.addProduct(caller), 'Color', []);
			await expect(link(widthId, groupId)).rejects.toBeInstanceOf(BadRequestException);

			for (const other of [sister, stranger]) {
				const foreignId = await database.addOptionGroup(other, await database.addProduct(other), 'Color', []);
				await expect(link(colorId, foreignId)).rejects.toBeInstanceOf(NotFoundException);
			}
		});

		it('keeps its options when it is unlinked, and stops following', async () => {
			const { id, valueIds } = await addList('COLOR', 'Red');
			const groupId = await database.addOptionGroup(caller, await database.addProduct(caller), 'Color', ['Red']);
			await link(id, groupId);

			await links.unlink(await attributes.findOneByIdString(id), groupId);
			await values.updateOf(id, valueIds[0], { value: 'Crimson' });
			await values.createOf(id, { value: 'Blue' });

			expect(await optionNames(groupId)).toEqual(['Red']);
		});

		it('keeps the option of a value a variant has, and offers it no longer once it is retired', async () => {
			const { id, valueIds } = await addList('COLOR', 'Red', 'Blue');
			const productId = await database.addProduct(caller);
			const usedId = await database.addOptionGroup(caller, productId, 'Color', []);
			const unusedId = await database.addOptionGroup(caller, await database.addProduct(caller), 'Color', []);
			await link(id, usedId);
			await link(id, unusedId);
			const variantId = await database.addVariant(caller, productId);
			await database.chooseOptions(variantId, usedId, ['Red']);

			await expect(values.deleteOf(id, valueIds[0])).rejects.toThrow(
				new BadRequestException('1 variant(s) have the value "Red". Soft delete it to stop offering it.')
			);
			await values.softRemoveOf(id, valueIds[0]);

			expect(await database.optionNamesOf(variantId)).toEqual(['Red']);
			expect(await optionNames(usedId)).toEqual(['Blue', 'Red']);
			expect(await optionNames(unusedId)).toEqual(['Blue']);
			await expect(variantAttributes.findByVariant(variantId)).resolves.toMatchObject([{ value: 'Red' }]);

			await values.softRecoverOf(id, valueIds[0]);
			expect(await optionNames(unusedId)).toEqual(['Blue', 'Red']);
			expect(await database.dataSource.manager.count(ProductOption)).toBe(4);
		});
	});

	describe('everything a variant is', () => {
		let productId: string;
		let variantId: string;
		let color: { id: string; valueIds: string[] };
		let size: { id: string; valueIds: string[] };
		let widthId: string;

		beforeEach(async () => {
			productId = await database.addProduct(caller);
			variantId = await database.addVariant(caller, productId);
			color = await addList('COLOR', 'Red', 'Blue');
			size = await addList('SIZE', 'S', 'M');
			({ id: widthId } = await addWidth());
			await link(color.id, await database.addOptionGroup(caller, productId, 'Color', []));
			const ownGroupId = await database.addOptionGroup(caller, productId, 'Finish', ['Matt', 'Gloss']);
			await database.chooseOptions(variantId, ownGroupId, ['Matt']);
		});

		it('is set by attribute, and an attribute that is not stated keeps its value', async () => {
			await variantAttributes.setValues(variantId, [
				{ attributeId: color.id, attributeValueId: color.valueIds[0] },
				{ attributeId: widthId, numericValue: 1.5 }
			]);
			expect(await database.optionNamesOf(variantId)).toEqual(['Matt', 'Red']);

			await expect(
				variantAttributes.setValues(variantId, [{ attributeId: color.id, attributeValueId: color.valueIds[1] }])
			).resolves.toEqual([
				expect.objectContaining({
					code: 'COLOR',
					kind: ItemAttributeKind.LIST,
					attributeValueId: color.valueIds[1],
					value: 'Blue'
				}),
				expect.objectContaining({ code: 'WIDTH', kind: ItemAttributeKind.RANGE, numericValue: 1.5 })
			]);
			expect(await database.optionNamesOf(variantId)).toEqual(['Blue', 'Matt']);
		});

		it('loses the value of an attribute that is stated without one, and nothing else', async () => {
			await variantAttributes.setValues(variantId, [
				{ attributeId: color.id, attributeValueId: color.valueIds[0] },
				{ attributeId: widthId, numericValue: 1.5 }
			]);

			await expect(
				variantAttributes.setValues(variantId, [
					{ attributeId: color.id, attributeValueId: null },
					{ attributeId: widthId }
				])
			).resolves.toEqual([]);
			expect(await database.optionNamesOf(variantId)).toEqual(['Matt']);
		});

		it('refuses a value of another attribute, and then changes nothing', async () => {
			await expect(
				variantAttributes.setValues(variantId, [
					{ attributeId: widthId, numericValue: 1.5 },
					{ attributeId: color.id, attributeValueId: size.valueIds[0] }
				])
			).rejects.toThrow(new BadRequestException('The chosen value is not one of the values of "COLOR".'));

			await expect(variantAttributes.findByVariant(variantId)).resolves.toEqual([]);
			expect(await database.optionNamesOf(variantId)).toEqual(['Matt']);
		});

		it('refuses a list value the item has no option group for', async () => {
			await expect(
				variantAttributes.setValues(variantId, [{ attributeId: size.id, attributeValueId: size.valueIds[0] }])
			).rejects.toThrow(/no option group for "SIZE"/);
		});

		it('refuses an attribute that is stated twice', async () => {
			await expect(
				variantAttributes.setValues(variantId, [
					{ attributeId: widthId, numericValue: 1 },
					{ attributeId: widthId, numericValue: 2 }
				])
			).rejects.toThrow(new BadRequestException('An attribute is stated more than once.'));
		});

		it('is read in the asked language, or in the default one', async () => {
			await attributes.update(color.id, { translations: [{ languageCode: 'fr', name: 'Color (fr)' }] });
			await values.updateOf(color.id, color.valueIds[0], {
				translations: [{ languageCode: 'fr', value: 'Red (fr)' }]
			});
			await variantAttributes.setValues(variantId, [
				{ attributeId: color.id, attributeValueId: color.valueIds[0] }
			]);

			await expect(variantAttributes.findByVariant(variantId, 'fr')).resolves.toMatchObject([
				{ name: 'Color (fr)', value: 'Red (fr)' }
			]);
			await expect(variantAttributes.findByVariant(variantId, 'de')).resolves.toMatchObject([
				{ name: 'COLOR', value: 'Red' }
			]);
		});
	});
});
