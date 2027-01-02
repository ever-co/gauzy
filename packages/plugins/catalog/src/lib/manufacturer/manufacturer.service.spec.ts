/**
 * The manufacturers of an organization, through the real service, on a real SQLite database.
 *
 * `item-master.mikro-orm.spec.ts` runs the same cases on MikroORM.
 */
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ItemManufacturerPart } from '../item-manufacturer-part/item-manufacturer-part.entity';
import { ICaller, ItemMasterDatabase, OPEN_TIMEOUT, signIn } from '../testing/item-master-database';
import { Manufacturer } from './manufacturer.entity';
import { ManufacturerService } from './manufacturer.service';

const TENANT = '10000000-0000-4000-8000-000000000001';
const OTHER_TENANT = '10000000-0000-4000-8000-000000000002';
const ORGANIZATION = '20000000-0000-4000-8000-000000000001';
const SISTER_ORGANIZATION = '20000000-0000-4000-8000-000000000002';
const FOREIGN_ORGANIZATION = '20000000-0000-4000-8000-000000000003';

describe('ManufacturerService', () => {
	let database: ItemMasterDatabase;
	let manufacturers: ManufacturerService;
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
		manufacturers = database.manufacturerService();
		signIn(caller);
	});

	afterEach(() => jest.restoreAllMocks());

	afterAll(() => database.close());

	/** Records the part number an item has at a manufacturer. */
	async function addPart(manufacturerId: string, partNumber: string): Promise<string> {
		const variantId = await database.addVariant(caller, await database.addProduct(caller));
		return database.add(ItemManufacturerPart, {
			tenantId: TENANT,
			organizationId: ORGANIZATION,
			variantId,
			manufacturerId,
			partNumber
		});
	}

	it('creates a manufacturer in the organization of the caller', async () => {
		const logoId = await database.addImage(caller);

		const { id } = await manufacturers.create({
			shortName: ' Old Mill ',
			fullName: 'Old Mill Works',
			website: 'https://old-mill.example.com',
			countryCode: 'DE',
			logoId
		});

		expect(await database.dataSource.manager.findOneBy(Manufacturer, { id })).toMatchObject({
			tenantId: TENANT,
			organizationId: ORGANIZATION,
			shortName: 'Old Mill',
			fullName: 'Old Mill Works',
			website: 'https://old-mill.example.com',
			countryCode: 'DE',
			logoId
		});
	});

	it('refuses a short name another manufacturer of the organization has', async () => {
		await manufacturers.create({ shortName: 'Old Mill' });
		const { id } = await manufacturers.create({ shortName: 'Orbit' });

		const refusal = new BadRequestException(
			'"Old Mill" is already the short name of another manufacturer of this organization.'
		);
		await expect(manufacturers.create({ shortName: 'Old Mill' })).rejects.toThrow(refusal);
		await expect(manufacturers.update(id, { shortName: 'Old Mill' })).rejects.toThrow(refusal);

		signIn(sister);
		await expect(manufacturers.create({ shortName: 'Old Mill' })).resolves.toMatchObject({
			organizationId: SISTER_ORGANIZATION
		});
	});

	it('keeps the logo and the other members an update does not state', async () => {
		const logoId = await database.addImage(caller);
		const { id } = await manufacturers.create({ shortName: 'Old Mill', fullName: 'Old Mill Works', logoId });

		await expect(manufacturers.update(id, { countryCode: 'DE' })).resolves.toMatchObject({
			shortName: 'Old Mill',
			fullName: 'Old Mill Works',
			countryCode: 'DE',
			logoId
		});
		await expect(manufacturers.update(id, { logoId: null })).resolves.toMatchObject({ logoId: null });
	});

	it('hides the manufacturers of another organization and of another tenant', async () => {
		const { id } = await manufacturers.create({ shortName: 'Old Mill' });

		for (const other of [sister, stranger]) {
			signIn(other);
			await expect(manufacturers.findOneInLanguage(id)).rejects.toBeInstanceOf(NotFoundException);
			await expect(manufacturers.findAll()).resolves.toEqual({ items: [], total: 0 });
			await expect(manufacturers.update(id, { fullName: 'Mine' })).rejects.toBeInstanceOf(NotFoundException);
			await manufacturers.delete(id).catch(() => undefined);
		}

		expect(await database.dataSource.manager.countBy(Manufacturer, { id })).toBe(1);
	});

	describe('its end', () => {
		it('is refused while items name it by a part number', async () => {
			const { id } = await manufacturers.create({ shortName: 'Old Mill' });
			await addPart(id, 'FN-100');

			const refusal = new BadRequestException(
				'The manufacturer "Old Mill" is named by 1 part number(s) of items. Remove them first.'
			);
			await expect(manufacturers.delete(id)).rejects.toThrow(refusal);
			await expect(manufacturers.softRemove(id)).rejects.toThrow(refusal);
			expect(await database.dataSource.manager.countBy(Manufacturer, { id })).toBe(1);
		});

		it('can be retired, and not deleted, while only retired part numbers name it', async () => {
			const { id } = await manufacturers.create({ shortName: 'Old Mill' });
			const partId = await addPart(id, 'FN-100');
			await database.dataSource.manager.softDelete(ItemManufacturerPart, { id: partId });

			await expect(manufacturers.delete(id)).rejects.toBeInstanceOf(BadRequestException);
			await manufacturers.softRemove(id);
			await expect(manufacturers.findOneInLanguage(id)).rejects.toBeInstanceOf(NotFoundException);
			await expect(manufacturers.softRecover(id)).resolves.toMatchObject({ shortName: 'Old Mill' });
		});

		it('deletes a manufacturer nothing names', async () => {
			const { id } = await manufacturers.create({ shortName: 'Old Mill' });

			await expect(manufacturers.delete(id)).resolves.toMatchObject({ affected: 1 });
			expect(await database.dataSource.manager.count(Manufacturer, { withDeleted: true })).toBe(0);
		});
	});
});
