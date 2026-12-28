/**
 * What a seller, an offering and a settlement may point at, against a real database holding two tenants.
 *
 * These rows are saved together with their outbox event, past the `create` and `update` of the CRUD base and so past
 * the cross-tenant check those run. A caller could store the contact, product or warehouse of another tenant on a row
 * of its own and read it back through `relations[]`.
 *
 * The services, both ownership checks and the SQLite database are real. `@gauzy/core` is doubled at the module boundary
 * for the reason the package's other suites give.
 */
jest.mock('@gauzy/core', () => {
	const { assertGraphNotForeign } = jest.requireActual('@gauzy/core/src/lib/core/crud/nested-graph-ownership.helper');
	const { assertPlainReferencesNotForeign } = jest.requireActual(
		'@gauzy/core/src/lib/core/crud/plain-reference-ownership.helper'
	);
	const decorator = () => () => undefined;

	class BaseEntity {}

	class TenantAwareCrudService {
		constructor(
			protected readonly typeOrmRepository: any,
			protected readonly mikroOrmRepository?: any
		) {}
	}

	return {
		AbstractValidationPipe: class AbstractValidationPipe {
			transform(value: any): any {
				return value;
			}
		},
		TenantAwareCrudService,
		assertGraphNotForeign,
		assertPlainReferencesNotForeign,
		CrudService: class {},
		BaseEntity,
		TenantBaseEntity: BaseEntity,
		TenantOrganizationBaseEntity: BaseEntity,
		TenantOrganizationBaseDTO: class {},
		MikroOrmBaseEntityRepository: class {},
		ColumnIndex: decorator,
		MultiORMColumn: decorator,
		MultiORMEntity: decorator,
		MultiORMManyToOne: decorator,
		MultiORMOneToMany: decorator,
		JsonColumn: decorator,
		IsSecret: decorator,
		EventOutboxService: class {},
		Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money,
		compareDecimalStrings: jest.requireActual('@gauzy/core/src/lib/money/decimal').compareDecimalStrings,
		isUniqueViolation: () => false,
		operationOf: jest.requireActual('@gauzy/core/src/lib/api/bulk').operationOf,
		ApiErrorCode: jest.requireActual('@gauzy/core/src/lib/core/errors/api-error-codes').ApiErrorCode,
		ApiException: jest.requireActual('@gauzy/core/src/lib/core/errors/api-exception').ApiException,
		Merchant: class {},
		OrganizationContact: class {},
		Product: class {},
		ProductVariant: class {},
		User: class {},
		Warehouse: class {},
		RequestContext: {
			currentUserId: () => null,
			currentTenantId: () => mockCaller.tenantId,
			currentOrganizationId: () => mockCaller.organizationId
		}
	};
});

import { ForbiddenException } from '@nestjs/common';
import { DataSource, EntitySchema, EntitySchemaColumnOptions } from 'typeorm';
import { SellerStatus } from '@gauzy/contracts';
import { Seller } from './seller/seller.entity';
import { SellerService } from './seller/seller.service';
import { SellerOfferingBulkOperation } from './seller-offering/seller-offering.bulk';
import { SellerOffering } from './seller-offering/seller-offering.entity';
import { SellerOfferingService } from './seller-offering/seller-offering.service';
import { SellerSettlement } from './seller-settlement/seller-settlement.entity';
import { SellerSettlementService } from './seller-settlement/seller-settlement.service';
import { SellerTransaction } from './seller-transaction/seller-transaction.entity';

const TENANT = 'a1000000-0000-4000-8000-00000000000a';
const OTHER_TENANT = 'b1000000-0000-4000-8000-00000000000b';
const ORGANIZATION = 'a2000000-0000-4000-8000-00000000000a';

const mockCaller: { tenantId: string | null; organizationId: string } = {
	tenantId: TENANT,
	organizationId: ORGANIZATION
};

const id: EntitySchemaColumnOptions = { primary: true, type: 'varchar', generated: 'uuid' };
const text: EntitySchemaColumnOptions = { type: 'varchar', nullable: true };
const list: EntitySchemaColumnOptions = { type: 'simple-json', nullable: true };

/** The tables the ids name, each with a row of the caller's tenant, of another one and of none. */
const TARGETS: Record<string, string> = {
	OrganizationContact: 'organization_contact',
	Merchant: 'merchant',
	User: 'user',
	ProductVariant: 'product_variant',
	Product: 'product',
	Warehouse: 'warehouse',
	SellerPayout: 'seller_payout',
	PaymentAccountHolder: 'payment_account_holder',
	ProductPrice: 'product_price',
	Channel: 'channel',
	Region: 'region'
};

const targetSchemas = Object.entries(TARGETS).map(
	([name, tableName]) => new EntitySchema<any>({ name, tableName, columns: { id, tenantId: text } })
);

const textColumns = (names: string[]) => Object.fromEntries(names.map((name) => [name, text]));

const manyToOne = (relations: Record<string, string>) =>
	Object.fromEntries(
		Object.entries(relations).map(([name, target]) => [
			name,
			{ type: 'many-to-one', target, joinColumn: { name: `${name}Id` } } as const
		])
	);

const SellerSchema = new EntitySchema<any>({
	name: 'Seller',
	target: Seller,
	tableName: 'seller',
	columns: {
		id,
		...textColumns(['tenantId', 'organizationId', 'code', 'name', 'status', 'payoutAccountHolderId']),
		...textColumns(['contactId', 'merchantId', 'userId']),
		channelIds: list,
		regionIds: list
	},
	relations: manyToOne({ contact: 'OrganizationContact', merchant: 'Merchant', user: 'User' })
});

const OfferingSchema = new EntitySchema<any>({
	name: 'SellerOffering',
	target: SellerOffering,
	tableName: 'seller_offering',
	columns: {
		id,
		...textColumns(['tenantId', 'organizationId', 'status', 'sellerSku', 'productPriceId']),
		...textColumns(['sellerId', 'variantId', 'productId', 'fulfilmentWarehouseId']),
		channelIds: list,
		regionIds: list
	},
	relations: manyToOne({
		seller: 'Seller',
		variant: 'ProductVariant',
		product: 'Product',
		fulfilmentWarehouse: 'Warehouse'
	})
});

const SettlementSchema = new EntitySchema<any>({
	name: 'SellerSettlement',
	target: SellerSettlement,
	tableName: 'seller_settlement',
	columns: {
		id,
		...textColumns(['tenantId', 'organizationId', 'status', 'providerKey', 'currency', 'payoutAccountHolderId']),
		...textColumns(['sellerId', 'payoutId'])
	},
	relations: manyToOne({ seller: 'Seller', payout: 'SellerPayout' })
});

const TransactionSchema = new EntitySchema<any>({
	name: 'SellerTransaction',
	target: SellerTransaction,
	tableName: 'seller_transaction',
	columns: { id, ...textColumns(['tenantId', 'organizationId', 'sellerId', 'currency', 'netAmount']) }
});

/** A member of a payload and the entity its id names; a list is written as a list of one. */
type Reference = [member: string, target: string];

const LISTS: Reference[] = [
	['channelIds', 'Channel'],
	['regionIds', 'Region']
];
const SELLER_EDIT: Reference[] = [
	['merchantId', 'Merchant'],
	['userId', 'User'],
	['payoutAccountHolderId', 'PaymentAccountHolder'],
	...LISTS
];
const OFFERING_EDIT: Reference[] = [
	['productId', 'Product'],
	['fulfilmentWarehouseId', 'Warehouse'],
	['productPriceId', 'ProductPrice'],
	...LISTS
];

describe('The marketplace writes point only at rows the tenant may use', () => {
	let dataSource: DataSource;
	let sellers: SellerService;
	let offerings: SellerOfferingService;
	let settlements: SellerSettlementService;
	let seller: any;
	let offering: any;
	let own: Record<string, string>;
	let foreign: Record<string, string>;
	let shared: Record<string, string>;

	const rows = (target: string) => dataSource.getRepository<any>(target);
	const valueOf = (member: string, rowId: string) => (member.endsWith('Ids') ? [rowId] : rowId);
	const targetsOf = async (tenantId: string | null) => {
		const ids: Record<string, string> = {};

		for (const target of Object.keys(TARGETS)) {
			const row = await rows(target).save({ tenantId });
			ids[target] = row.id;
		}

		return ids;
	};

	beforeEach(async () => {
		mockCaller.tenantId = TENANT;
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [...targetSchemas, SellerSchema, OfferingSchema, SettlementSchema, TransactionSchema],
			synchronize: true
		});
		await dataSource.initialize();

		own = await targetsOf(TENANT);
		foreign = await targetsOf(OTHER_TENANT);
		shared = await targetsOf(null);

		const scope = { tenantId: TENANT, organizationId: ORGANIZATION };
		seller = await rows('Seller').save({
			...scope,
			code: 'S-1',
			status: SellerStatus.ACTIVE,
			contactId: own.OrganizationContact
		});
		offering = await rows('SellerOffering').save({
			...scope,
			status: 'DRAFT',
			sellerId: seller.id,
			variantId: own.ProductVariant
		});

		const outbox: any = { append: jest.fn() };
		const none: any = {};
		sellers = new SellerService(rows('Seller') as any, none, outbox, none, none, none);
		offerings = new SellerOfferingService(rows('SellerOffering') as any, none, rows('Seller') as any, outbox);
		settlements = new SellerSettlementService(
			rows('SellerSettlement') as any,
			none,
			rows('SellerTransaction') as any,
			outbox
		);
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	/** Every write, the ids it takes, and the table it writes. */
	const writes: Array<{
		name: string;
		table: string;
		references: Reference[];
		write: (values: Record<string, unknown>) => Promise<any>;
	}> = [
		{
			name: 'a new seller',
			table: 'Seller',
			references: [['contactId', 'OrganizationContact'], ...SELLER_EDIT],
			write: (values) =>
				sellers.createSeller({ code: 'S-2', contactId: own.OrganizationContact, ...values } as any)
		},
		{
			name: 'an edited seller',
			table: 'Seller',
			references: SELLER_EDIT,
			write: (values) => sellers.updateSeller(seller.id, values as any)
		},
		{
			name: 'a new offering',
			table: 'SellerOffering',
			references: [['variantId', 'ProductVariant'], ...OFFERING_EDIT],
			write: (values) =>
				offerings.createOffering({ sellerId: seller.id, variantId: own.ProductVariant, ...values } as any)
		},
		{
			name: 'an edited offering',
			table: 'SellerOffering',
			references: OFFERING_EDIT,
			write: (values) => offerings.updateOffering(offering.id, values as any)
		},
		{
			name: 'a published offering',
			table: 'SellerOffering',
			references: [['channelIds', 'Channel']],
			write: ({ channelIds }) => offerings.publish(offering.id, channelIds as string[])
		},
		{
			name: 'an offering published in a batch',
			table: 'SellerOffering',
			references: [['channelIds', 'Channel']],
			write: ({ channelIds }) =>
				offerings.applyBulkItem({
					id: offering.id,
					operation: SellerOfferingBulkOperation.PUBLISH,
					channelIds
				} as any)
		},
		{
			name: 'the channels and regions of an offering',
			table: 'SellerOffering',
			references: LISTS,
			write: (values) => offerings.setChannelSets(offering.id, values)
		},
		{
			name: 'a recorded settlement',
			table: 'SellerSettlement',
			references: [
				['payoutId', 'SellerPayout'],
				['payoutAccountHolderId', 'PaymentAccountHolder']
			],
			write: (values) =>
				settlements.record({ sellerId: seller.id, providerKey: 'manual', currency: 'EUR', ...values } as any)
		}
	];

	const cases = writes.flatMap(({ name, table, references, write }) =>
		references.map(([member, target]) => ({ name, table, member, target, write }))
	);

	it.each(cases)('refuses $member of another tenant on $name, and writes nothing', async (current) => {
		const { member, table, target, write } = current;
		const before = await rows(table).find();

		await expect(write({ [member]: valueOf(member, foreign[target]) })).rejects.toBeInstanceOf(ForbiddenException);

		expect(await rows(table).find()).toEqual(before);
	});

	it.each(cases)('stores $member of the own tenant, or of none, on $name', async (current) => {
		const { member, table, target, write } = current;

		for (const rowId of [own[target], shared[target]]) {
			const value = valueOf(member, rowId);
			const written = await write({ [member]: value, code: rowId });

			expect(await rows(table).findOneBy({ id: written.id })).toMatchObject({ [member]: value });
		}
	});

	it('refuses the seller of another tenant on a settlement', async () => {
		const foreignSeller = await rows('Seller').save({ tenantId: OTHER_TENANT, code: 'S-9' });
		const settlement = { sellerId: foreignSeller.id, providerKey: 'manual', currency: 'EUR' };

		await expect(settlements.record(settlement as any)).rejects.toBeInstanceOf(ForbiddenException);

		expect(await rows('SellerSettlement').count()).toBe(0);
	});

	it('takes an id off again, and leaves the ones it does not name', async () => {
		await sellers.updateSeller(seller.id, { merchantId: own.Merchant, channelIds: [own.Channel] } as any);
		await sellers.updateSeller(seller.id, { merchantId: null, name: 'Renamed' } as any);

		expect(await rows('Seller').findOneBy({ id: seller.id })).toMatchObject({
			merchantId: null,
			name: 'Renamed',
			channelIds: [own.Channel],
			contactId: own.OrganizationContact
		});
	});

	it('checks nothing when no tenant is calling', async () => {
		mockCaller.tenantId = null;
		const input = { code: 'S-3', contactId: own.OrganizationContact, merchantId: foreign.Merchant };

		const created = await sellers.createSeller(input as any);

		expect(created.merchantId).toBe(foreign.Merchant);
	});
});
