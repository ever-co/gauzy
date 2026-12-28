// The registry's barrels drag in the entity graph through `@gauzy/core`; the controller only needs its decorators
// and pipes, and the service it hands its options to.
jest.mock('@gauzy/common', () => ({ Public: () => () => undefined }));
jest.mock('@gauzy/core', () => ({
	PermissionGuard: class PermissionGuard {},
	TenantPermissionGuard: class TenantPermissionGuard {},
	Permissions: () => () => undefined,
	UUIDValidationPipe: class UUIDValidationPipe {},
	ReservedKeyValidationPipe: class ReservedKeyValidationPipe {}
}));
jest.mock('../../domain/entities/plugin-tag.entity', () => ({ PluginTag: class PluginTag {} }));
jest.mock('../../domain/services/plugin-tag.service', () => ({ PluginTagService: class PluginTagService {} }));
jest.mock('../../domain/services/plugin.service', () => ({ PluginService: class PluginService {} }));
jest.mock('../../shared/dto/plugin-tag.dto', () => new Proxy({}, { get: () => class {} }));

import { FindOperator } from 'typeorm';
import { PluginTagController } from './plugin-tag.controller';

/** The public controller, and the options of the reads it ran. */
function publicController() {
	const service = {
		findAll: jest.fn(async () => ({ items: [], total: 0 })),
		count: jest.fn(async () => 0)
	};
	return { controller: new PluginTagController(service as any, {} as any), service };
}

/**
 * `GET /plugin-tags` is public. It takes from the query string only the DTO's own ids as a filter, the `plugin` and
 * `tag` relations, a sort order on those, and a page; every other store option stays on the server.
 */
describe('the public plugin-tag list', () => {
	it('loads the plugin and the tag of each row, and nothing under them', async () => {
		const { controller, service } = publicController();

		await controller.findAll(
			{
				relations: [
					'plugin',
					'tag',
					'plugin.settings',
					'plugin.subscriptions.billings',
					'plugin.pluginTenants.allowedUsers',
					'tag.organization'
				]
			},
			{} as any
		);

		const [options] = service.findAll.mock.calls[0] as unknown as [Record<string, unknown>];
		expect(options.relations).toEqual(['plugin', 'tag']);
	});

	it('loads no relation it was not asked for, in the object form Express gives nested keys', async () => {
		const { controller, service } = publicController();

		await controller.findAll({ relations: { plugin: { settings: true }, tag: true } }, {} as any);

		const [options] = service.findAll.mock.calls[0] as unknown as [Record<string, unknown>];
		expect(options.relations).toEqual(['plugin', 'tag']);
	});

	it('takes only a page from the query string: no select, no withDeleted, no other store option', async () => {
		const { controller, service } = publicController();

		await controller.findAll(
			{
				skip: '20',
				take: '10',
				select: { plugin: { settings: { value: true } } },
				withDeleted: 'true',
				loadRelationIds: 'true',
				where: { plugin: { settings: { value: 'x' } } }
			},
			{} as any
		);

		const [options] = service.findAll.mock.calls[0] as unknown as [Record<string, unknown>];
		expect(Object.keys(options).sort()).toEqual(['order', 'relations', 'skip', 'take', 'where']);
		expect(options).toMatchObject({ skip: 20, take: 10, relations: [], where: {} });
	});

	it('refuses a page that is not a whole number of zero or more', async () => {
		const { controller, service } = publicController();

		await controller.findAll({ skip: '-1', take: { $gt: 0 } }, {} as any);

		const [options] = service.findAll.mock.calls[0] as unknown as [Record<string, unknown>];
		expect(options.skip).toBeUndefined();
		expect(options.take).toBeUndefined();
	});

	it('sorts on the row, the plugin and the tag only, never on what lies under them', async () => {
		const { controller, service } = publicController();

		await controller.findAll(
			{ order: { createdAt: 'DESC', plugin: { name: 'ASC', settings: { value: 'ASC' } } } },
			{} as any
		);

		const [options] = service.findAll.mock.calls[0] as unknown as [Record<string, unknown>];
		expect(options.order).toEqual({ createdAt: 'DESC', plugin: { name: 'ASC' } });
	});

	it('filters on the ids the DTO declares only, never on a relation', async () => {
		const { controller, service } = publicController();
		const filter = {
			pluginId: 'plugin-1',
			tenantId: 'tenant-1',
			plugin: { settings: { value: 'sk-live' } },
			tag: { organizationId: 'organization-of-tenant-b' },
			createdAt: { $gt: 0 }
		};

		await controller.findAll({}, filter as any);

		const [options] = service.findAll.mock.calls[0] as unknown as [Record<string, unknown>];
		expect(options.where).toEqual({ pluginId: 'plugin-1', tenantId: 'tenant-1' });
	});

	it('answers a count on the same filter as the list', async () => {
		const { controller, service } = publicController();

		await controller.findAll({}, { plugin: { settings: { value: 'sk-live' } } } as any, 'count');

		expect(service.count).toHaveBeenCalledWith({ where: {} });
		expect(service.findAll).not.toHaveBeenCalled();
	});

	it('filters on the lists of ids as IN conditions', async () => {
		const { controller, service } = publicController();

		await controller.findAll({}, { pluginIds: ['plugin-1', 'plugin-2'], tagIds: [{ $ne: '' }] } as any);

		const [options] = service.findAll.mock.calls[0] as unknown as [{ where: Record<string, unknown> }];
		expect(Object.keys(options.where)).toEqual(['pluginId']);
		expect(options.where.pluginId).toBeInstanceOf(FindOperator);
		expect((options.where.pluginId as FindOperator<string[]>).value).toEqual(['plugin-1', 'plugin-2']);
	});
});
