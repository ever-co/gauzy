// Must stay first: loads the entity graph before the services pull an entity.
import '../entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { DataSource, EntitySchema } from 'typeorm';
import { AddressOwnerType } from '@gauzy/contracts';
import { RequestContext } from '../context';
import { AddressService } from '../../address/address.service';
import { ContactGroupService } from '../../contact-group/contact-group.service';
import { InvoiceItemService } from '../../invoice-item/invoice-item.service';
import { InvoiceService } from '../../invoice/invoice.service';
import { OrganizationVendorService } from '../../organization-vendor/organization-vendor.service';
import { PaymentAccountHolderService } from '../../payment-account-holder/payment-account-holder.service';
import { PaymentMethodTokenService } from '../../payment-method-token/payment-method-token.service';
import { ProductOptionGroupService } from '../../product-option/product-option-group.service';
import { ProductOptionService } from '../../product-option/product-option.service';
import { ProductVariantService } from '../../product-variant/product-variant.service';
import { ProductService } from '../../product/product.service';
import { SequenceService } from '../../sequence/sequence.service';
import { TenantSettingService } from '../../tenant/tenant-setting/tenant-setting.service';
import { WebhookSubscriptionService } from '../../webhook/webhook-subscription.service';
import { CrudService } from './crud.service';
import { TenantAwareCrudService } from './tenant-aware-crud.service';

/**
 * Some core columns hold the id of another row with no relation declared, so the check of the CRUD base, which reads
 * relation metadata, does not see them. Each service states its own (see `assertPlainReferencesNotForeign`); this spec
 * asks every write that takes such an id from a request.
 *
 * The rows the ids name are real rows of an in-memory SQLite database. The write of the CRUD base is a double: what is
 * asked here is whether it is reached, and with the id as the caller stated it.
 */

const TENANT_A = 'c0e00000-0000-4000-8000-00000000000a';
const TENANT_B = 'c0e00000-0000-4000-8000-00000000000b';
const RECORD = 'c0e00000-0000-4000-8000-0000000000d1';

const ROW = {
	own: 'c0e00000-0000-4000-8000-0000000001a1',
	foreign: 'c0e00000-0000-4000-8000-0000000001b1',
	retiredForeign: 'c0e00000-0000-4000-8000-0000000001b2',
	ofNoTenant: 'c0e00000-0000-4000-8000-0000000001c1',
	missing: 'c0e00000-0000-4000-8000-0000000001ff'
};

const TABLES = [
	'address',
	'channel',
	'item_attribute',
	'item_attribute_value',
	'organization',
	'organization_contact',
	'organization_vendor',
	'payment_provider',
	'payment_term',
	'price_list',
	'purchase_order_line',
	'seller',
	'tax_category',
	'tax_regime',
	'unit',
	'warehouse'
];

const targetSchema = (table: string) =>
	new EntitySchema<any>({
		name: `Target_${table}`,
		tableName: table,
		columns: {
			id: { primary: true, type: 'varchar' },
			tenantId: { type: 'varchar', nullable: true },
			deletedAt: { type: 'datetime', nullable: true, deleteDate: true }
		}
	});

interface IWrite {
	/** The write and the column it takes. */
	write: string;
	/** Runs the write with the column stating the id. */
	run: (id: string) => Promise<unknown>;
}

describe('writes that store the id of a row they have no relation to', () => {
	let dataSource: DataSource;
	const stored = jest.fn();

	/** A service with its repository on the database of the test, and the members its write needs besides. */
	const serviceOf = <T extends object>(type: { prototype: T }, members: object = {}): any => {
		const repository = {
			manager: dataSource.manager,
			create: (row: object) => row,
			save: (row: object) => stored(row)
		};
		const properties = {
			_typeOrmRepository: repository,
			typeOrmRepository: repository,
			typeOrmAddressRepository: repository,
			typeOrmPaymentAccountHolderRepository: repository,
			typeOrmPaymentMethodTokenRepository: repository,
			typeOrmSequenceRepository: repository,
			typeOrmWebhookSubscriptionRepository: repository,
			...members
		};
		const descriptors = Object.fromEntries(
			Object.entries(properties).map(([name, value]) => [name, { value, writable: true, configurable: true }])
		);
		return Object.create(type.prototype, descriptors);
	};

	const contactGroups = () =>
		serviceOf(ContactGroupService, {
			assertCodeAvailable: async () => undefined,
			findGroupOrFail: async () => ({ id: RECORD, code: 'VIP' }),
			contactGroupEventPublisher: { groupChanged: async () => undefined }
		});

	const webhooks = () =>
		serviceOf(WebhookSubscriptionService, {
			assertEvents: () => undefined,
			assertUrlAllowed: () => undefined,
			generateSecret: () => 'generated',
			encryptionService: { encrypt: (value: string) => value },
			getSubscription: async () => ({ id: RECORD }),
			redact: (row: unknown) => row
		});

	const addresses = (storedOwner: string = ROW.own) =>
		serviceOf(AddressService, {
			resolveCountryId: async () => null,
			findAddressOrFail: async () => ({
				id: RECORD,
				countryCode: 'FR',
				ownerType: AddressOwnerType.WAREHOUSE,
				ownerId: storedOwner
			})
		});

	const instruments = () =>
		serviceOf(PaymentMethodTokenService, {
			assertProviderIssued: () => ({ providerKey: 'provider', token: 'reference' }),
			findHolderRecord: async () => ({ id: RECORD, providerKey: 'provider' }),
			// The lookup before the write: reaching it is reaching the write.
			findReusableToken: async (_providerKey: string, token: string) => {
				stored(token);
				return null;
			},
			findTokenOrFail: async () => ({ id: RECORD, type: 'CARD', status: 'ACTIVE' }),
			assertExpiryFitsKind: () => undefined
		});

	const accountHolders = () =>
		serviceOf(PaymentAccountHolderService, {
			findHolderOrFail: async () => ({ id: RECORD, status: 'ACTIVE' })
		});

	const settings = () => serviceOf(TenantSettingService, { namesOfRows: async () => [] });

	const lines = () =>
		serviceOf(InvoiceItemService, {
			replaceLinesUnchangedSince: async (_invoiceId: string, input: unknown) => stored(input)
		});

	const series = () =>
		serviceOf(SequenceService, {
			seriesManager: {},
			lockSeries: async () => null,
			insertSeries: async (row: object) => stored(row)
		});

	const ownerWrites = (Object.values(AddressOwnerType) as AddressOwnerType[]).map((ownerType) => ({
		write: `AddressService.createAddress, the owner of kind ${ownerType}`,
		run: (ownerId: string) =>
			addresses().createAddress({ line1: '1 Main Street', city: 'Paris', countryCode: 'FR', ownerType, ownerId })
	}));

	const vendorWrites = ['paymentTermId', 'taxRegimeId', 'contactId'].flatMap((column) => [
		{
			write: `OrganizationVendorService.create, ${column}`,
			run: (id: string) => serviceOf(OrganizationVendorService).create({ name: 'Vendor', [column]: id })
		},
		{
			write: `OrganizationVendorService.update, ${column}`,
			run: (id: string) => serviceOf(OrganizationVendorService).update(RECORD, { [column]: id })
		}
	]);

	const variantColumns = ['taxCategoryId', 'stockUnitId', 'salesUnitId', 'purchaseUnitId', 'weightUnitId'];
	const variantWrites = variantColumns.flatMap((column) => [
		{
			write: `ProductVariantService.create, ${column}`,
			run: (id: string) => serviceOf(ProductVariantService).create({ [column]: id })
		},
		{
			write: `ProductVariantService.save, ${column}`,
			run: (id: string) => serviceOf(ProductVariantService).save({ id: RECORD, [column]: id })
		},
		{
			write: `ProductVariantService.saveMany, ${column}`,
			run: (id: string) => serviceOf(ProductVariantService).saveMany([{}, { [column]: id }])
		},
		{
			write: `ProductVariantService.update, ${column}`,
			run: (id: string) => serviceOf(ProductVariantService).update(RECORD, { [column]: id })
		},
		{
			write: `ProductService.create, ${column} of a variant`,
			run: (id: string) => serviceOf(ProductService).create({ variants: [{}, { [column]: id }] })
		},
		{
			write: `ProductService.save, ${column} of a variant`,
			run: (id: string) => serviceOf(ProductService).save({ variants: [{}, { [column]: id }] })
		}
	]);

	const invoiceWrites = ['organizationContactId', 'paymentTermId'].map((column) => ({
		write: `InvoiceService.create, ${column}`,
		run: (id: string) => serviceOf(InvoiceService).create({ [column]: id })
	}));

	const WRITES: IWrite[] = [
		{
			write: 'SequenceService.createSeries, channelId',
			run: (channelId) => series().createSeries({ key: 'invoice', channelId })
		},
		{
			write: 'ContactGroupService.createGroup, priceListId',
			run: (priceListId) => contactGroups().createGroup({ code: 'VIP', name: 'VIP', priceListId })
		},
		{
			write: 'ContactGroupService.updateGroup, priceListId',
			run: (priceListId) => contactGroups().updateGroup(RECORD, { priceListId })
		},
		{
			write: 'WebhookSubscriptionService.createSubscription, channelId',
			run: (channelId) => webhooks().createSubscription({ url: 'https://example.com', events: ['a'], channelId })
		},
		{
			write: 'WebhookSubscriptionService.updateSubscription, channelId',
			run: (channelId) => webhooks().updateSubscription(RECORD, { channelId })
		},
		{
			write: 'TenantSettingService.create, channelId',
			run: (channelId) => settings().create({ name: 'theme', value: 'dark', channelId })
		},
		{
			write: 'TenantSettingService.update, channelId',
			run: (channelId) => settings().update(RECORD, { channelId })
		},
		...vendorWrites,
		...variantWrites,
		{
			write: 'ProductOptionService.create, attributeValueId',
			run: (attributeValueId) => serviceOf(ProductOptionService).create({ name: 'Red', attributeValueId })
		},
		{
			write: 'ProductOptionService.save, attributeValueId',
			run: (attributeValueId) => serviceOf(ProductOptionService).save({ name: 'Red', attributeValueId })
		},
		{
			write: 'ProductOptionService.update, attributeValueId',
			run: (attributeValueId) => serviceOf(ProductOptionService).update(RECORD, { attributeValueId })
		},
		{
			write: 'ProductOptionGroupService.saveMany, attributeId',
			run: (attributeId) => serviceOf(ProductOptionGroupService).saveMany([{ name: 'Color', attributeId }])
		},
		...invoiceWrites,
		{
			write: 'InvoiceService.create, purchaseOrderLineId of a line',
			run: (purchaseOrderLineId) =>
				serviceOf(InvoiceService).create({ invoiceItems: [{}, { purchaseOrderLineId }] })
		},
		{
			write: 'InvoiceItemService.create, purchaseOrderLineId',
			run: (purchaseOrderLineId) => lines().create({ purchaseOrderLineId })
		},
		{
			write: 'InvoiceItemService.update, purchaseOrderLineId',
			run: (purchaseOrderLineId) => lines().update(RECORD, { purchaseOrderLineId })
		},
		{
			write: 'InvoiceItemService.createBulk, purchaseOrderLineId',
			run: (purchaseOrderLineId) => lines().createBulk(RECORD, [{}, { purchaseOrderLineId }], new Date())
		},
		{
			write: 'PaymentAccountHolderService.createHolder, paymentProviderId',
			run: (paymentProviderId) => accountHolders().createHolder({ providerKey: 'provider', paymentProviderId })
		},
		{
			write: 'PaymentAccountHolderService.updateHolder, paymentProviderId',
			run: (paymentProviderId) => accountHolders().updateHolder(RECORD, { paymentProviderId })
		},
		{
			write: 'PaymentMethodTokenService.recordProviderInstrument, billingAddressId',
			run: (billingAddressId) =>
				instruments()
					.recordProviderInstrument({ accountHolderId: RECORD, billingAddressId })
					// The transaction that follows the lookup is not part of the question.
					.catch((error: unknown) => {
						if (error instanceof ForbiddenException) {
							throw error;
						}
					})
		},
		{
			write: 'PaymentMethodTokenService.updateToken, billingAddressId',
			run: (billingAddressId) => instruments().updateToken(RECORD, { billingAddressId })
		},
		...ownerWrites,
		{
			write: 'AddressService.updateAddress, ownerId',
			run: (ownerId) => addresses().updateAddress(RECORD, { ownerId })
		}
	];

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: TABLES.map(targetSchema),
			synchronize: true,
			logging: false
		});
		await dataSource.initialize();

		for (const table of TABLES) {
			await dataSource.getRepository(`Target_${table}`).insert([
				{ id: ROW.own, tenantId: TENANT_A },
				{ id: ROW.foreign, tenantId: TENANT_B },
				{ id: ROW.retiredForeign, tenantId: TENANT_B, deletedAt: new Date() },
				{ id: ROW.ofNoTenant, tenantId: null }
			]);
		}
	});

	beforeEach(() => {
		stored.mockReset();
		stored.mockImplementation(async (row: unknown) => row);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT_A);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(null);
		jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(true);
		jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(true);

		for (const base of [CrudService.prototype, TenantAwareCrudService.prototype] as any[]) {
			jest.spyOn(base, 'create').mockImplementation(async (row: unknown) => stored(row));
			jest.spyOn(base, 'save').mockImplementation(async (row: unknown) => stored(row));
			jest.spyOn(base, 'saveMany').mockImplementation(async (rows: unknown) => stored(rows));
			jest.spyOn(base, 'update').mockImplementation(async (_id: unknown, patch: unknown) => stored(patch));
		}
	});

	afterEach(() => jest.restoreAllMocks());

	afterAll(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	describe.each(WRITES)('$write', ({ run }) => {
		it.each(['foreign', 'retiredForeign'] as const)(
			'is refused when it names a row of another tenant (%s), and stores nothing',
			async (row) => {
				await expect(run(ROW[row])).rejects.toBeInstanceOf(ForbiddenException);
				expect(stored).not.toHaveBeenCalled();
			}
		);

		it.each(['own', 'ofNoTenant', 'missing'] as const)('is stored when it names a row that is %s', async (row) => {
			await run(ROW[row]);
			expect(stored).toHaveBeenCalled();
		});

		it('is stored when no tenant is calling, as a job writes it', async () => {
			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(null);
			await run(ROW.foreign);
			expect(stored).toHaveBeenCalled();
		});
	});

	describe('a row that already holds the id of another tenant', () => {
		it('stays editable when the change does not state the id', async () => {
			await addresses(ROW.foreign).updateAddress(RECORD, { city: 'Lyon' });
			expect(stored).toHaveBeenCalledWith(expect.objectContaining({ city: 'Lyon', ownerId: ROW.foreign }));
		});

		it('may release the id', async () => {
			await serviceOf(OrganizationVendorService).update(RECORD, { paymentTermId: null });
			expect(stored).toHaveBeenCalledWith({ paymentTermId: null });
		});
	});
});
