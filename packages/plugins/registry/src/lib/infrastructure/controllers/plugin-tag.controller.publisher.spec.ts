/**
 * A tag shows on the public page of its plugin, whatever tenant the tag is stored for. The routes that file one took
 * the plugin from the body and never asked who published it; they now take a plugin the caller's tenant published.
 */
const mockContext = { tenantId: 'tenant-1' as string | null };

jest.mock('@gauzy/common', () => ({ Public: () => () => undefined }));
jest.mock('@gauzy/core', () => ({
	PermissionGuard: class {},
	TenantPermissionGuard: class {},
	Permissions: () => () => undefined,
	UUIDValidationPipe: class {},
	ReservedKeyValidationPipe: class {},
	RequestContext: { currentTenantId: () => mockContext.tenantId }
}));
jest.mock('../../application', () => ({ AutoTagPluginCommand: class {} }));
jest.mock('../../domain/entities', () => ({ Plugin: class {} }));
jest.mock('../../domain/repositories', () => ({ MikroOrmPluginRepository: class {}, TypeOrmPluginRepository: class {} }));
jest.mock('../../domain/services/registry-crud.service', () => ({ RegistryCrudService: class {} }));
jest.mock('../../domain/entities/plugin-tag.entity', () => ({ PluginTag: class {} }));
jest.mock('../../domain/services/plugin-tag.service', () => ({ PluginTagService: class {} }));
jest.mock('../../shared/dto/plugin-tag.dto', () => new Proxy({}, { get: () => class {} }));

import { ForbiddenException } from '@nestjs/common';
import { PluginService } from '../../domain/services/plugin.service';
import { PluginTagController } from './plugin-tag.controller';

/** Who published each plugin of the store: a user of the caller's tenant, one of another tenant, nobody. */
const PUBLISHERS: Record<string, { tenantId: string } | null> = {
	'plugin-of-a-colleague': { tenantId: 'tenant-1' },
	'plugin-of-another-tenant': { tenantId: 'tenant-2' },
	'plugin-of-nobody': null
};

function controllerWith(storedPluginId = 'plugin-of-a-colleague') {
	const tags = {
		create: jest.fn(async (row: object) => row),
		update: jest.fn(async (_id: string, row: object) => row),
		bulkCreate: jest.fn(async () => ({ created: 1, existing: 0, pluginTags: [] })),
		findOneByIdString: jest.fn(async () => ({ id: 'plugin-tag-1', pluginId: storedPluginId }))
	};
	const plugins = Object.assign(Object.create(PluginService.prototype), {
		findOneOrFailByIdString: jest.fn(async (id: string) =>
			id in PUBLISHERS ? { success: true, record: { id, uploadedBy: PUBLISHERS[id] } } : { success: false }
		)
	}) as PluginService;
	return { controller: new PluginTagController(tags as never, plugins), tags };
}

describe('tagging a plugin', () => {
	beforeEach(() => {
		mockContext.tenantId = 'tenant-1';
	});

	it.each(['plugin-of-another-tenant', 'plugin-of-nobody', 'no-such-plugin'])('refuses %s', async (pluginId) => {
		const { controller, tags } = controllerWith();

		await expect(controller.create({ pluginId, tagId: 'tag-1' })).rejects.toThrow(ForbiddenException);
		await expect(controller.update('plugin-tag-1', { pluginId })).rejects.toThrow(ForbiddenException);
		await expect(controller.batchCreate({ pluginId, tagIds: ['tag-1'] })).rejects.toThrow(ForbiddenException);
		expect(tags.create).not.toHaveBeenCalled();
		expect(tags.update).not.toHaveBeenCalled();
		expect(tags.bulkCreate).not.toHaveBeenCalled();
	});

	it('refuses to change what a tag says while it is on the plugin of another tenant', async () => {
		const { controller, tags } = controllerWith('plugin-of-another-tenant');

		await expect(controller.update('plugin-tag-1', { tagId: 'tag-2' })).rejects.toThrow(ForbiddenException);
		expect(tags.update).not.toHaveBeenCalled();
	});

	it('refuses everything to a caller with no tenant', async () => {
		mockContext.tenantId = null;
		const { controller } = controllerWith();

		await expect(controller.create({ pluginId: 'plugin-of-a-colleague', tagId: 'tag-1' })).rejects.toThrow(
			ForbiddenException
		);
	});

	it('lets the publisher and their colleagues tag it, as before', async () => {
		const { controller, tags } = controllerWith();
		const described = { pluginId: 'plugin-of-a-colleague', tagId: 'tag-1' };

		await controller.create(described);
		await controller.update('plugin-tag-1', { tagId: 'tag-2' });
		await controller.batchCreate({ pluginId: 'plugin-of-a-colleague', tagIds: ['tag-1'] });

		expect(tags.create).toHaveBeenCalledWith(described);
		expect(tags.update).toHaveBeenCalledWith('plugin-tag-1', { tagId: 'tag-2' });
		expect(tags.bulkCreate).toHaveBeenCalledTimes(1);
	});

	it('leaves out a plugin object of the body, which would win over the id that was checked', async () => {
		const { controller, tags } = controllerWith();
		const described = { pluginId: 'plugin-of-a-colleague', tagId: 'tag-1' };
		const body = { ...described, plugin: { id: 'plugin-of-another-tenant' } };

		await controller.create(body);
		await controller.update('plugin-tag-1', body);

		expect((tags.create.mock.calls as unknown[][])[0][0]).toEqual(described);
		expect((tags.update.mock.calls as unknown[][])[0][1]).toEqual(described);
	});
});
