/**
 * `@gauzy/core` is doubled at the module boundary for the reason the package's other service suites give: its barrel
 * boots the whole application. The service is the real one, over a table kept in memory; whose rows it may touch is
 * pinned against a database in `catalog-tenant-scope.db.spec.ts`.
 */
jest.mock('@gauzy/core', () => {
	const decorator = () => () => undefined;

	class BaseEntity {}

	return {
		TenantAwareCrudService: class {
			constructor(protected readonly typeOrmRepository: unknown) {}
		},
		TenantOrganizationBaseEntity: BaseEntity,
		TenantOrganizationBaseDTO: class {},
		MikroOrmBaseEntityRepository: class {},
		ColumnIndex: decorator,
		MultiORMColumn: decorator,
		MultiORMEntity: decorator,
		MultiORMManyToOne: decorator,
		ProductVariant: class ProductVariant {},
		assertPlainReferencesNotForeign: async () => undefined,
		RequestContext: { currentTenantId: () => 'tenant-1', currentOrganizationId: () => 'org-1' }
	};
});

import { PublicationStatus } from '../catalog.types';
import { ProductVariantChannel } from './product-variant-channel.entity';
import { ProductVariantChannelService } from './product-variant-channel.service';

const { ACTIVE, ARCHIVED, DRAFT } = PublicationStatus;
const VARIANT = 'variant-1';
const JANUARY = new Date('2026-01-15T12:00:00.000Z');
const MARCH = new Date('2026-03-01T09:30:00.000Z');
const TODAY = new Date('2026-06-01T08:00:00.000Z');

function serviceOver(start: Partial<ProductVariantChannel>[]) {
	const rows = start.map((row, index) => ({ id: `row-${index}`, variantId: VARIANT, ...row }));
	const manager = {
		count: async () => 1,
		transaction: async (run: (inside: unknown) => Promise<void>) => run(manager),
		update: async (_entity: unknown, id: string, change: object) => {
			Object.assign(rows.find((row) => row.id === id) ?? {}, change);
		},
		insert: async (_entity: unknown, row: Partial<ProductVariantChannel>) => {
			rows.push({ id: `row-${rows.length}`, variantId: VARIANT, ...row });
		},
		delete: async (_entity: unknown, ids: string[]) => {
			rows.splice(0, rows.length, ...rows.filter((row) => !ids.includes(row.id)));
		}
	};
	const repository = { manager, find: async () => rows.map((row) => ({ ...row })) };
	return new ProductVariantChannelService(repository as never, undefined as never);
}

describe('ProductVariantChannelService: when a variant was taken off a channel', () => {
	beforeEach(() => jest.useFakeTimers({ now: TODAY }));

	afterEach(() => jest.useRealTimers());

	it('keeps the moment of a channel that was off before the set was written', async () => {
		const service = serviceOver([
			{ channelId: 'web', status: ACTIVE, publishedAt: JANUARY },
			{ channelId: 'store', status: ARCHIVED, publishedAt: JANUARY, unpublishedAt: MARCH }
		]);
		const [web, store] = await service.replacePublications(VARIANT, [
			{ channelId: 'web', status: ARCHIVED },
			{ channelId: 'store', status: ARCHIVED }
		]);
		expect(web).toMatchObject({ status: ARCHIVED, publishedAt: JANUARY, unpublishedAt: TODAY });
		expect(store).toMatchObject({ status: ARCHIVED, publishedAt: JANUARY, unpublishedAt: MARCH });
	});

	it('forgets it when the channel is published again, and states a new one the next time', async () => {
		const service = serviceOver([
			{ channelId: 'store', status: ARCHIVED, publishedAt: JANUARY, unpublishedAt: MARCH }
		]);
		const [published] = await service.replacePublications(VARIANT, [{ channelId: 'store', status: ACTIVE }]);
		expect(published).toMatchObject({ status: ACTIVE, unpublishedAt: null });
		const [withdrawn] = await service.replacePublications(VARIANT, [{ channelId: 'store', status: ARCHIVED }]);
		expect(withdrawn).toMatchObject({ status: ARCHIVED, unpublishedAt: TODAY });
	});

	it('states one for a channel that is off without a moment, and for a new row', async () => {
		const service = serviceOver([{ channelId: 'store', status: ARCHIVED }]);
		const rows = await service.replacePublications(VARIANT, [
			{ channelId: 'store', status: ARCHIVED },
			{ channelId: 'web', status: DRAFT }
		]);
		expect(rows.map(({ unpublishedAt }) => unpublishedAt)).toEqual([TODAY, TODAY]);
	});
});
