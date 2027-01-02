/**
 * The brands of an organization, through the real service, on a real SQLite database.
 *
 * `item-master.mikro-orm.spec.ts` runs the same cases on MikroORM.
 */
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Product } from '@gauzy/core';
import { ICaller, ItemMasterDatabase, OPEN_TIMEOUT, signIn } from '../testing/item-master-database';
import { BrandTranslation } from './brand-translation.entity';
import { Brand } from './brand.entity';
import { BrandService } from './brand.service';

const TENANT = '10000000-0000-4000-8000-000000000001';
const OTHER_TENANT = '10000000-0000-4000-8000-000000000002';
const ORGANIZATION = '20000000-0000-4000-8000-000000000001';
const SISTER_ORGANIZATION = '20000000-0000-4000-8000-000000000002';
const FOREIGN_ORGANIZATION = '20000000-0000-4000-8000-000000000003';

describe('BrandService', () => {
	let database: ItemMasterDatabase;
	let brands: BrandService;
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
		brands = database.brandService();
		signIn(caller);
	});

	afterEach(() => jest.restoreAllMocks());

	afterAll(() => database.close());

	it('creates a brand in the organization of the caller, with its logo and its words per language', async () => {
		const logoId = await database.addImage(caller);

		const { id } = await brands.create({
			code: ' ACM ',
			name: 'Acme',
			description: 'Tools',
			website: 'https://acme.example.com',
			logoId,
			translations: [{ languageCode: 'fr', name: 'Acme (fr)', description: 'Tools (fr)' }]
		});

		const stored = await database.dataSource.manager.findOneByOrFail(Brand, { id });
		expect(stored).toMatchObject({
			tenantId: TENANT,
			organizationId: ORGANIZATION,
			code: 'ACM',
			name: 'Acme',
			description: 'Tools',
			website: 'https://acme.example.com',
			logoId
		});
		expect(stored.translations).toHaveLength(1);
		expect(stored.translations[0]).toMatchObject({
			languageCode: 'fr',
			name: 'Acme (fr)',
			description: 'Tools (fr)',
			tenantId: TENANT,
			organizationId: ORGANIZATION
		});
	});

	describe('the code', () => {
		it('is held by one brand of an organization', async () => {
			await brands.create({ code: 'ACM', name: 'Acme' });

			await expect(brands.create({ code: 'ACM', name: 'Another' })).rejects.toThrow(
				new BadRequestException('"ACM" is already the code of another brand of this organization.')
			);
			expect(await database.dataSource.manager.count(Brand)).toBe(1);
		});

		it('can be held by a brand of each organization', async () => {
			await brands.create({ code: 'ACM', name: 'Acme' });
			signIn(sister);

			await expect(brands.create({ code: 'ACM', name: 'Acme' })).resolves.toMatchObject({
				organizationId: SISTER_ORGANIZATION
			});
		});

		it('cannot be changed to that of another brand, and can be stated again', async () => {
			await brands.create({ code: 'ACM', name: 'Acme' });
			const { id } = await brands.create({ code: 'ORB', name: 'Orbit' });

			await expect(brands.update(id, { code: 'ACM' })).rejects.toBeInstanceOf(BadRequestException);
			await expect(brands.update(id, { code: 'ORB', name: 'Orbital' })).resolves.toMatchObject({
				code: 'ORB',
				name: 'Orbital'
			});
		});

		it('is free again once its brand is retired, which then cannot come back', async () => {
			const retired = await brands.create({ code: 'ACM', name: 'Acme' });
			await brands.softRemove(retired.id);
			await brands.create({ code: 'ACM', name: 'The new Acme' });

			await expect(brands.softRecover(retired.id)).rejects.toBeInstanceOf(BadRequestException);
		});
	});

	describe('the scope', () => {
		it('hides the brands of another organization and of another tenant', async () => {
			const { id } = await brands.create({ code: 'ACM', name: 'Acme' });

			for (const other of [sister, stranger]) {
				signIn(other);
				await expect(brands.findOneInLanguage(id)).rejects.toBeInstanceOf(NotFoundException);
				await expect(brands.findAll({ where: { code: 'ACM' } })).resolves.toEqual({ items: [], total: 0 });
				await expect(brands.update(id, { name: 'Mine' })).rejects.toBeInstanceOf(NotFoundException);
				await expect(brands.softRemove(id)).rejects.toBeInstanceOf(NotFoundException);
				await brands.delete(id).catch(() => undefined);
			}

			expect(await database.dataSource.manager.findOneBy(Brand, { id })).toMatchObject({ name: 'Acme' });
		});

		it('refuses to write a brand into another organization, or to move one there', async () => {
			await expect(
				brands.create({ code: 'ACM', name: 'Acme', organizationId: SISTER_ORGANIZATION })
			).rejects.toThrow();
			const { id } = await brands.create({ code: 'ACM', name: 'Acme' });

			await expect(brands.update(id, { organizationId: SISTER_ORGANIZATION })).rejects.toThrow(
				new BadRequestException('The brand cannot be moved to another organization.')
			);
			expect(await database.dataSource.manager.countBy(Brand, { organizationId: SISTER_ORGANIZATION })).toBe(0);
		});

		it('lets a tenant administrator write the brand of an organization it names', async () => {
			signIn({ ...caller, isTenantAdmin: true });

			await expect(
				brands.create({ code: 'ACM', name: 'Acme', organizationId: SISTER_ORGANIZATION })
			).resolves.toMatchObject({ organizationId: SISTER_ORGANIZATION });
		});
	});

	describe('the logo', () => {
		it('stays when an update does not state it, and goes when it is null', async () => {
			const logoId = await database.addImage(caller);
			const { id } = await brands.create({ code: 'ACM', name: 'Acme', logoId });

			await expect(brands.update(id, { name: 'Acme Tools' })).resolves.toMatchObject({ logoId });
			await expect(brands.update(id, { logoId: null })).resolves.toMatchObject({ logoId: null });
		});

		it('can be an image the whole tenant shares, and not one of another organization or tenant', async () => {
			const shared = await database.addImage({ tenantId: TENANT });
			await expect(brands.create({ code: 'ACM', name: 'Acme', logoId: shared })).resolves.toMatchObject({
				logoId: shared
			});

			for (const other of [sister, stranger]) {
				const logoId = await database.addImage(other);
				await expect(brands.create({ code: 'ORB', name: 'Orbit', logoId })).rejects.toThrow(
					new NotFoundException('The logo was not found.')
				);
			}
		});
	});

	describe('the languages', () => {
		it('falls back to the default language, member by member', async () => {
			const { id } = await brands.create({
				code: 'ACM',
				name: 'Acme',
				description: 'Tools',
				translations: [{ languageCode: 'fr', name: 'Acme (fr)' }]
			});

			await expect(brands.findOneInLanguage(id, 'fr')).resolves.toMatchObject({
				name: 'Acme (fr)',
				description: 'Tools'
			});
			await expect(brands.findOneInLanguage(id, 'de')).resolves.toMatchObject({
				name: 'Acme',
				description: 'Tools'
			});
			await expect(brands.findOneInLanguage(id)).resolves.toMatchObject({ name: 'Acme' });
			const { items } = await brands.findAll({ language: 'fr' } as never);
			expect(items.map(({ name }) => name)).toEqual(['Acme (fr)']);
		});

		it('keeps the translations an update does not state, and replaces them by those it does', async () => {
			const { id } = await brands.create({
				code: 'ACM',
				name: 'Acme',
				translations: [
					{ languageCode: 'fr', name: 'Acme (fr)' },
					{ languageCode: 'de', name: 'Acme (de)' }
				]
			});

			await brands.update(id, { name: 'Acme Tools' });
			expect(await database.dataSource.manager.countBy(BrandTranslation, { referenceId: id })).toBe(2);

			const { translations } = await brands.update(id, {
				translations: [
					{ languageCode: 'fr', name: 'Acme Tools (fr)' },
					{ languageCode: 'es', name: 'Acme (es)' }
				]
			});
			expect(translations.map(({ languageCode, name }) => `${languageCode}: ${name}`).sort()).toEqual([
				'es: Acme (es)',
				'fr: Acme Tools (fr)'
			]);
		});

		it('refuses a language that is listed twice', async () => {
			await expect(
				brands.create({
					code: 'ACM',
					name: 'Acme',
					translations: [
						{ languageCode: 'fr', name: 'Acme (fr)' },
						{ languageCode: 'fr', name: 'Acme (de)' }
					]
				})
			).rejects.toThrow(new BadRequestException('The translation in "fr" is listed twice.'));
		});
	});

	describe('its end', () => {
		it('leaves the items without a brand when the brand is deleted, live or retired', async () => {
			for (const code of ['ACM', 'ORB']) {
				const { id } = await brands.create({
					code,
					name: code,
					translations: [{ languageCode: 'fr', name: code }]
				});
				const productId = await database.addProduct(caller, { brandId: id });
				if (code === 'ORB') {
					await brands.softRemove(id);
				}

				await expect(brands.delete(id)).resolves.toMatchObject({ affected: 1 });

				const { manager } = database.dataSource;
				expect(await manager.findOneBy(Product, { id: productId })).toMatchObject({ brandId: null });
				expect(await manager.count(Brand, { where: { id }, withDeleted: true })).toBe(0);
				expect(await manager.count(BrandTranslation, { where: { referenceId: id }, withDeleted: true })).toBe(
					0
				);
			}
		});

		it('hides a retired brand and brings it back with its translations and its items', async () => {
			const { id } = await brands.create({
				code: 'ACM',
				name: 'Acme',
				translations: [{ languageCode: 'fr', name: 'Acme (fr)' }]
			});
			const productId = await database.addProduct(caller, { brandId: id });

			await brands.softRemove(id);
			await expect(brands.findOneInLanguage(id)).rejects.toBeInstanceOf(NotFoundException);
			await expect(brands.findAll()).resolves.toEqual({ items: [], total: 0 });

			await brands.softRecover(id);
			await expect(brands.findOneInLanguage(id, 'fr')).resolves.toMatchObject({ name: 'Acme (fr)' });
			expect(await database.dataSource.manager.findOneBy(Product, { id: productId })).toMatchObject({
				brandId: id
			});
		});
	});
});
