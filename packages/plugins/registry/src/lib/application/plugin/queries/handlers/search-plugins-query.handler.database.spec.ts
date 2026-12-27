import { DataSource, EntitySchema, SelectQueryBuilder } from 'typeorm';

// The handler only needs the ORM enum, the LIKE operator, the sort allowlists and the entity classes: the real ones
// drag in the whole entity graph through `@gauzy/core`. The classes below are mapped with the same names, columns
// and relations, so the queries run against a real database.
jest.mock('@gauzy/core', () => ({
	LIKE_OPERATOR: 'LIKE',
	MultiORMEnum: { TypeORM: 'typeorm', MikroORM: 'mikro-orm' },
	RequestContext: { currentTenantId: jest.fn(() => 'tenant-1') }
}));
jest.mock('../../../../domain', () => ({
	PluginService: class PluginService {},
	Plugin: class Plugin {},
	PluginVersion: class PluginVersion {},
	PluginInstallation: class PluginInstallation {},
	PluginTag: class PluginTag {},
	PluginSubscriptionPlan: class PluginSubscriptionPlan {}
}));
jest.mock('../../../../shared', () => ({
	PLUGIN_SORTABLE_FIELDS: [
		'name',
		'author',
		'uploadedAt',
		'lastDownloadedAt',
		'downloadCount',
		'createdAt',
		'updatedAt'
	],
	PLUGIN_SORT_DIRECTIONS: ['ASC', 'DESC']
}));

import { RequestContext } from '@gauzy/core';
import { Plugin, PluginInstallation, PluginSubscriptionPlan, PluginTag, PluginVersion } from '../../../../domain';
import { SearchPluginsQuery } from '../search-plugins.query';
import { SearchPluginsQueryHandler } from './search-plugins-query.handler';

class Tag {}

const id = { type: 'varchar', primary: true } as const;
const text = { type: 'varchar', nullable: true } as const;
const deletedAt = { type: Date, nullable: true, deleteDate: true } as const;
const pluginRelation = { type: 'many-to-one', target: 'Plugin', joinColumn: { name: 'pluginId' } } as const;

const entities = [
	new EntitySchema<any>({
		name: 'Plugin',
		target: Plugin,
		tableName: 'plugins',
		columns: {
			id,
			name: text,
			author: text,
			status: text,
			type: text,
			license: text,
			categoryId: text,
			requiresSubscription: { type: Boolean, default: false },
			isFeatured: { type: Boolean, default: false },
			isVerified: { type: Boolean, default: false },
			createdAt: { type: Date, createDate: true },
			deletedAt
		},
		relations: {
			versions: { type: 'one-to-many', target: 'PluginVersion', inverseSide: 'plugin' },
			subscriptionPlans: { type: 'one-to-many', target: 'PluginSubscriptionPlan', inverseSide: 'plugin' },
			pluginTags: { type: 'one-to-many', target: 'PluginTag', inverseSide: 'plugin' }
		}
	}),
	new EntitySchema<any>({
		name: 'PluginVersion',
		target: PluginVersion,
		tableName: 'plugin_versions',
		columns: { id, number: text, downloadCount: { type: Number, default: 0 }, pluginId: text, deletedAt },
		relations: { plugin: pluginRelation }
	}),
	new EntitySchema<any>({
		name: 'PluginInstallation',
		target: PluginInstallation,
		tableName: 'plugin_installations',
		columns: { id, status: text, pluginId: text, tenantId: text, deletedAt },
		relations: { plugin: pluginRelation }
	}),
	new EntitySchema<any>({
		name: 'PluginSubscriptionPlan',
		target: PluginSubscriptionPlan,
		tableName: 'plugin_subscription_plans',
		columns: {
			id,
			pluginId: text,
			price: { type: 'decimal', precision: 10, scale: 2, default: 0 },
			isActive: { type: Boolean, default: true },
			deletedAt
		},
		relations: { plugin: pluginRelation }
	}),
	new EntitySchema<any>({
		name: 'PluginTag',
		target: PluginTag,
		tableName: 'plugin_tags',
		columns: { id, pluginId: text, tagId: text, deletedAt },
		relations: {
			plugin: pluginRelation,
			tag: { type: 'many-to-one', target: 'Tag', joinColumn: { name: 'tagId' } }
		}
	}),
	new EntitySchema<any>({ name: 'Tag', target: Tag, tableName: 'tag', columns: { id, name: text, deletedAt } })
];

describe('SearchPluginsQueryHandler on a real database', () => {
	let dataSource: DataSource;

	/** Runs the search and answers the page. */
	const search = (filters: Record<string, unknown>) =>
		new SearchPluginsQueryHandler({
			ormType: 'typeorm',
			typeOrmPluginRepository: dataSource.getRepository(Plugin)
		} as any).execute(new SearchPluginsQuery({ sortBy: 'name', sortDirection: 'ASC', ...filters } as any));

	/** The names found, in order, after checking that the total counts each plugin once. */
	const names = async (filters: Record<string, unknown>) => {
		const { items, total } = await search(filters);
		expect(total).toBe(items.length);
		return items.map(({ name }) => name);
	};

	beforeAll(async () => {
		dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities, synchronize: true });
		await dataSource.initialize();

		const deleted = new Date();
		await dataSource.getRepository(Plugin).insert([
			{
				id: 'a',
				name: 'alpha',
				author: 'ever',
				status: 'ACTIVE',
				isVerified: true,
				license: 'MIT',
				categoryId: 'c1',
				type: 'DESKTOP'
			},
			{
				id: 'b',
				name: 'beta',
				author: 'ever',
				status: 'INACTIVE',
				isFeatured: true,
				license: 'MIT-0',
				categoryId: 'c2',
				type: 'WEB',
				requiresSubscription: true
			},
			{
				id: 'c',
				name: 'gamma',
				author: 'other',
				status: 'ARCHIVED',
				categoryId: 'c3',
				type: 'MOBILE',
				requiresSubscription: true
			}
		] as any);
		await dataSource.getRepository(PluginVersion).insert([
			{ id: 'a1', pluginId: 'a', number: '1.0.0', downloadCount: 5 },
			{ id: 'a2', pluginId: 'a', number: '2.0.0', downloadCount: 7 },
			{ id: 'b1', pluginId: 'b', number: '1.0.0', downloadCount: 30 },
			{ id: 'b2', pluginId: 'b', number: '3.0.0', downloadCount: 100, deletedAt: deleted }
		] as any);
		await dataSource.getRepository(PluginSubscriptionPlan).insert([
			// A plan of a plugin that does not require a subscription does not make it a paid one
			{ id: 's1', pluginId: 'a', price: 20 },
			{ id: 's2', pluginId: 'b', price: 20 },
			{ id: 's3', pluginId: 'b', price: 200 },
			{ id: 's4', pluginId: 'c', price: 60 },
			{ id: 's5', pluginId: 'c', price: 5, isActive: false }
		] as any);
		await dataSource.getRepository(PluginInstallation).insert([
			{ id: 'i1', pluginId: 'a', tenantId: 'tenant-1', status: 'INSTALLED' },
			{ id: 'i2', pluginId: 'a', tenantId: 'tenant-1', status: 'INSTALLED' },
			{ id: 'i3', pluginId: 'b', tenantId: 'tenant-1', status: 'UNINSTALLED' },
			{ id: 'i4', pluginId: 'c', tenantId: 'tenant-2', status: 'INSTALLED' }
		] as any);
		await dataSource.getRepository(Tag).insert([
			{ id: 't1', name: 'time' },
			{ id: 't2', name: 'crm' }
		] as any);
		await dataSource.getRepository(PluginTag).insert([
			{ id: 'p1', pluginId: 'a', tagId: 't1' },
			{ id: 'p2', pluginId: 'a', tagId: 't2' },
			{ id: 'p3', pluginId: 'b', tagId: 't2' },
			{ id: 'p4', pluginId: 'c', tagId: 't2', deletedAt: deleted }
		] as any);
	});

	afterAll(async () => {
		if (dataSource?.isInitialized) await dataSource.destroy();
	});

	it.each([[[]], [['versions']]])('filters by version with relations %j', async (relations) => {
		expect(await names({ version: '1.0.0', relations })).toEqual(['alpha', 'beta']);
		expect(await names({ version: '3.0.0', relations })).toEqual([]);
	});

	it('applies the version together with the other filters', async () => {
		expect(await names({ version: '1.0.0', status: 'ACTIVE', relations: ['versions'] })).toEqual(['alpha']);
	});

	it('keeps every version of a plugin found by one of them', async () => {
		const { items } = await search({ version: '2.0.0', relations: ['versions'] });
		expect(items[0].versions.map(({ number }) => number).sort()).toEqual(['1.0.0', '2.0.0']);
	});

	it('filters by tag name, once per plugin', async () => {
		expect(await names({ tags: ['time', 'crm'] })).toEqual(['alpha', 'beta']);
		expect(await names({ tags: ['time'] })).toEqual(['alpha']);
	});

	it('filters by the verified flag', async () => {
		expect(await names({ isVerified: true })).toEqual(['alpha']);
		expect(await names({ isVerified: false })).toEqual(['beta', 'gamma']);
	});

	it('filters by the featured flag', async () => {
		expect(await names({ isFeatured: true })).toEqual(['beta']);
	});

	it('takes one value or a list', async () => {
		expect(await names({ status: 'ACTIVE' })).toEqual(['alpha']);
		expect(await names({ status: ['ACTIVE', 'INACTIVE'] })).toEqual(['alpha', 'beta']);
		expect(await names({ type: ['WEB', 'MOBILE'] })).toEqual(['beta', 'gamma']);
		expect(await names({ categoryId: ['c1', 'c3'] })).toEqual(['alpha', 'gamma']);
		expect(await names({ status: [] })).toEqual(['alpha', 'beta', 'gamma']);
	});

	it('matches a license partially, and a list of licenses exactly', async () => {
		expect(await names({ license: 'MIT' })).toEqual(['alpha', 'beta']);
		expect(await names({ license: ['MIT'] })).toEqual(['alpha']);
	});

	it('filters by the price of the active plans, other plugins being free', async () => {
		expect(await names({ minPrice: 0, maxPrice: 0 })).toEqual(['alpha']);
		expect(await names({ maxPrice: 50 })).toEqual(['alpha', 'beta']);
		expect(await names({ minPrice: 1, maxPrice: 50 })).toEqual(['beta']);
		expect(await names({ minPrice: 30, maxPrice: 100 })).toEqual(['gamma']);
		expect(await names({ minPrice: 100 })).toEqual(['beta']);
		expect(await names({ minPrice: 1, status: 'ACTIVE' })).toEqual([]);
	});

	it("filters by the current installations of the caller's tenant", async () => {
		expect(await names({ hasInstallations: true })).toEqual(['alpha']);
		expect(await names({ hasInstallations: false })).toEqual(['beta', 'gamma']);
	});

	it('tells a caller without a tenant nothing about installations', async () => {
		jest.mocked(RequestContext.currentTenantId).mockReturnValue(null);
		try {
			expect(await names({ hasInstallations: true })).toEqual([]);
			expect(await names({ hasInstallations: false })).toEqual(['alpha', 'beta', 'gamma']);
		} finally {
			jest.mocked(RequestContext.currentTenantId).mockReturnValue('tenant-1');
		}
	});

	it('keeps the own-column filter and the relations of a list request that also sorts', async () => {
		const relations = ['subscriptionPlans', 'pluginTags.tag'];
		const { items, total } = await search({ where: { status: 'INACTIVE' }, relations });

		expect(total).toBe(1);
		expect(items[0]).toMatchObject({ name: 'beta', pluginTags: [{ id: 'p3', tag: { name: 'crm' } }] });
		expect((items[0] as any).subscriptionPlans.map(({ id }) => id).sort()).toEqual(['s2', 's3']);
	});

	it('refuses an own-column filter on a name that is not a column', async () => {
		await expect(search({ where: { '1=1) OR (1': '1' } })).rejects.toThrow(/was not found/);
	});

	it.each([0, 1])('answers the first page for skip %i', async (skip) => {
		// SQLite takes a negative offset for none, PostgreSQL and MySQL refuse it: the offset itself is checked
		const offset = jest.spyOn(SelectQueryBuilder.prototype, 'skip');
		const { items } = await search({ skip, take: 2 });
		expect(items.map(({ name }) => name)).toEqual(['alpha', 'beta']);
		expect(offset).toHaveBeenCalledWith(0);
		offset.mockRestore();
	});

	it('filters by the downloads of all versions', async () => {
		expect(await names({ minDownloads: 12 })).toEqual(['alpha', 'beta']);
		expect(await names({ maxDownloads: 12 })).toEqual(['alpha', 'gamma']);
		expect(await names({ minDownloads: 1, maxDownloads: 12 })).toEqual(['alpha']);
	});

	it.each([[[]], [['versions']]])('sorts and pages by downloads with relations %j', async (relations) => {
		const sort = { sortBy: 'downloadCount', sortDirection: 'DESC', relations };
		expect(await names(sort)).toEqual(['beta', 'alpha', 'gamma']);

		const { items, total } = await search({ ...sort, skip: 2, take: 1 });
		expect(items.map(({ name }) => name)).toEqual(['alpha']);
		expect(total).toBe(3);
	});
});
