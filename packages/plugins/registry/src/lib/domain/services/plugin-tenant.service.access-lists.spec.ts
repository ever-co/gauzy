const TIMEOUT = 15 * 60 * 1000;

const TENANT = '7d000000-0000-4000-8000-000000000001';
const DENIED = '7d000000-0000-4000-8000-000000000002';
const PLUGIN = '7d000000-0000-4000-8000-000000000003';
const PLUGIN_TENANT = '7d000000-0000-4000-8000-000000000004';

/**
 * The deny list of a plugin tenant, read from a real table: the row `findByPluginAndTenant()` answers does not carry
 * its lists, and `hasUserAccess()` takes an absent list for an empty one.
 */
describe('PluginTenantService.withAccessLists', () => {
	it(
		'loads the lists an ordinary read leaves out, by id only',
		async () => {
			const previousType = process.env.DB_TYPE;
			process.env.DB_TYPE = 'better-sqlite3';
			try {
				await jest.isolateModulesAsync(async () => {
					const { DataSource } = require('typeorm');
					const { coreEntities, RequestContext, Tenant, User } = require('@gauzy/core');
					const registry = require('../../../index');
					const { TypeOrmPluginTenantRepository } = require(
						'../repositories/tenant/type-orm-plugin-tenant.repository'
					);
					const { entities, Plugin, PluginTenant, PluginTenantService } = registry;

					const dataSource = new DataSource({
						type: 'better-sqlite3',
						database: ':memory:',
						entities: [...coreEntities, ...entities],
						synchronize: true
					});
					await dataSource.initialize();
					try {
						await dataSource.query('PRAGMA foreign_keys = OFF');
						await dataSource.getRepository(Tenant).insert([{ id: TENANT, name: 'Registry' }]);
						await dataSource
							.getRepository(User)
							.insert([{ id: DENIED, email: 'denied@example.com', tenantId: TENANT }]);
						await dataSource.getRepository(Plugin).insert([{ id: PLUGIN, name: 'Free plugin' }]);
						const pluginTenants = dataSource.getRepository(PluginTenant);
						await pluginTenants.save(
							pluginTenants.create({
								id: PLUGIN_TENANT,
								pluginId: PLUGIN,
								tenantId: TENANT,
								enabled: true,
								deniedUsers: [{ id: DENIED }]
							})
						);
						jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({});
						jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: 'caller', tenantId: TENANT });
						jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);

						const service = new PluginTenantService(new TypeOrmPluginTenantRepository(pluginTenants), {});
						const read = await service.findByPluginAndTenant(PLUGIN, TENANT);
						const withLists = await service.withAccessLists(read);

						// The ordinary read lets the denied user in; the lists keep them out
						expect(read.hasUserAccess(DENIED, [])).toBe(true);
						expect(withLists.hasUserAccess(DENIED, [])).toBe(false);
						expect(withLists.id).toBe(PLUGIN_TENANT);
						expect(withLists.deniedUsers.map((user: any) => user.id)).toEqual([DENIED]);
						expect(withLists.deniedUsers[0].email).toBeUndefined();
						expect(read.deniedUsers).toBeUndefined();
					} finally {
						await dataSource.destroy();
					}
				});
			} finally {
				if (previousType === undefined) delete process.env.DB_TYPE;
				else process.env.DB_TYPE = previousType;
				jest.restoreAllMocks();
			}
		},
		TIMEOUT
	);
});
