/**
 * The variant a recurring line delivers, against a real database holding two tenants.
 *
 * `variantId` is no relation, so no check of the platform saw it: a caller could store, and have priced, the variant of
 * another tenant on a subscription of its own.
 *
 * The service, the ownership check and the SQLite database are real; `@gauzy/core` is doubled at the module boundary
 * for the reason the package's other suites give.
 */
const mockCaller = { tenantId: 'tenant-a' as string | null };

jest.mock('@gauzy/core', () => {
	const { assertPlainReferencesNotForeign } = jest.requireActual(
		'@gauzy/core/src/lib/core/crud/plain-reference-ownership.helper'
	);
	const decorator = () => () => undefined;

	class BaseEntity {}

	class TenantAwareCrudService {
		constructor(protected readonly typeOrmRepository: any) {}

		async create(entity: any): Promise<any> {
			return this.typeOrmRepository.save(this.typeOrmRepository.create(entity));
		}

		async update(id: any, partial: any): Promise<any> {
			return this.typeOrmRepository.update(id, partial);
		}

		async softDelete(id: any): Promise<any> {
			return this.typeOrmRepository.softDelete(id);
		}
	}

	return {
		assertPlainReferencesNotForeign,
		TenantAwareCrudService,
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
		VersionedColumn: decorator,
		JsonColumn: decorator,
		ColumnNumericTransformerPipe: class {},
		BaseEvent: class {},
		EventBus: class {},
		Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money,
		SequenceService: class SequenceService {},
		RequestContext: {
			currentTenantId: () => mockCaller.tenantId,
			currentOrganizationId: () => 'organization-a'
		}
	};
});

import { ForbiddenException } from '@nestjs/common';
import { DataSource, EntitySchema, EntitySchemaColumnOptions } from 'typeorm';
import { SubscriptionItem } from './subscription-item.entity';
import { SubscriptionItemService } from './subscription-item.service';

const id: EntitySchemaColumnOptions = { primary: true, type: 'varchar', generated: 'uuid' };
const text: EntitySchemaColumnOptions = { type: 'varchar', nullable: true };
const scope = { tenantId: text, organizationId: text };

const schemas = [
	new EntitySchema<any>({ name: 'ProductVariant', tableName: 'product_variant', columns: { id, ...scope } }),
	new EntitySchema<any>({
		name: 'SubscriptionItem',
		target: SubscriptionItem,
		tableName: 'subscription_item',
		columns: {
			id,
			...scope,
			subscriptionId: text,
			variantId: text,
			quantity: text,
			unitPrice: text,
			position: { type: 'int', nullable: true },
			deletedAt: { type: 'datetime', nullable: true, deleteDate: true }
		}
	})
];

describe('A recurring line delivers only a variant the tenant may use', () => {
	let dataSource: DataSource;
	let service: SubscriptionItemService;
	let unitPriceOf: jest.Mock;

	const rows = (name: string) => dataSource.getRepository<any>(name) as any;
	const lines = () => rows('SubscriptionItem').find();

	const writes = [
		{
			name: 'a line set',
			write: (variantId: string) => service.replaceItems('subscription-1', [{ variantId }], 'USD' as any)
		},
		{
			name: 'the default line of a plan',
			write: (variantId: string) => service.replaceItems('subscription-1', [], 'USD' as any, undefined, variantId)
		},
		{
			name: 'an added line',
			write: (variantId: string) => service.addItem('subscription-1', { variantId }, 'USD' as any)
		}
	];

	beforeEach(async () => {
		mockCaller.tenantId = 'tenant-a';
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: schemas,
			synchronize: true
		});
		await dataSource.initialize();
		unitPriceOf = jest.fn(async () => ({ unitPrice: '5' }));
		const pricing: any = { resolveRecurringPrice: unitPriceOf };
		service = new SubscriptionItemService(rows('SubscriptionItem'), undefined as any, pricing);
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	it.each(writes)('refuses a variant of another tenant in $name, before it is priced', async ({ write }) => {
		const foreign = await rows('ProductVariant').save({ tenantId: 'tenant-b' });

		await expect(write(foreign.id)).rejects.toBeInstanceOf(ForbiddenException);

		expect(unitPriceOf).not.toHaveBeenCalled();
		expect(await lines()).toEqual([]);
	});

	it.each(
		writes.flatMap((write) => [
			{ ...write, tenantId: 'tenant-a' },
			{ ...write, tenantId: null }
		])
	)('stores a variant of $tenantId in $name', async ({ tenantId, write }) => {
		const variant = await rows('ProductVariant').save({ tenantId });

		await write(variant.id);

		expect(await lines()).toMatchObject([{ subscriptionId: 'subscription-1', variantId: variant.id }]);
	});

	it('checks nothing when no tenant is calling', async () => {
		const variant = await rows('ProductVariant').save({ tenantId: 'tenant-b' });
		mockCaller.tenantId = null;

		await expect(service.prepareItems([{ variantId: variant.id }], 'USD' as any)).resolves.toHaveLength(1);
	});
});
