/**
 * `PATCH /plugins/:id` and `PUT /plugins/:pluginId/versions/:versionId` change the sources of a plugin the caller
 * published. For an uploaded source the whole description was written, `versionId` included, which moved the row under
 * another plugin's version. A change now stays on the row, and on the version, it was found under.
 */
jest.mock('@gauzy/core', () => ({ MultiORMEnum: {}, RequestContext: {} }));
jest.mock('./registry-crud.service', () => ({ RegistryTenantAwareCrudService: class {} }));
jest.mock('../entities/plugin-source.entity', () => ({ PluginSource: class {} }));
jest.mock('../repositories/mikro-orm-plugin-source.repository', () => ({ MikroOrmPluginSourceRepository: class {} }));
jest.mock('../repositories/type-orm-plugin-source.repository', () => ({ TypeOrmPluginSourceRepository: class {} }));
jest.mock('../../domain', () => ({ PluginSourceService: class {}, PluginVersionService: class {} }));
jest.mock('../../shared', () => ({}));

import { PluginSourceType } from '@gauzy/contracts';
import { BadRequestException } from '@nestjs/common';
import { UpdatePluginVersionCommandHandler } from '../../application/plugin-version/commands/handlers/update-plugin-version-command.handler';
import { PluginSourceService } from './plugin-source.service';

const VERSION = 'version-a';
const SOURCE = 'source-a';

/** An uploaded source as a request may describe it: its new file, and a row identity and owner of its own. */
const described = {
	id: SOURCE,
	type: PluginSourceType.GAUZY,
	fileName: 'plugin-2.0.0.zip',
	fileKey: 'plugins/plugin-2.0.0.zip',
	versionId: 'version-of-another-plugin',
	version: { id: 'version-of-another-plugin' },
	tenantId: 'tenant-b',
	tenant: { id: 'tenant-b' },
	organizationId: 'organization-b',
	organization: { id: 'organization-b' }
};

const written = {
	type: PluginSourceType.GAUZY,
	architecture: undefined,
	operatingSystem: undefined,
	fileName: 'plugin-2.0.0.zip',
	fileKey: 'plugins/plugin-2.0.0.zip'
};

function sourceStore() {
	return {
		findOneOrFailByWhereOptions: jest.fn(async () => ({ success: true })),
		update: jest.fn(async () => undefined)
	};
}

describe('changing an uploaded plugin source', () => {
	it('writes the description of the source and leaves the row where it is, from the plugin route', async () => {
		const store = sourceStore();
		const service = Object.assign(Object.create(PluginSourceService.prototype), store) as PluginSourceService;

		await service.updateSource(described as never, VERSION);

		expect(store.findOneOrFailByWhereOptions).toHaveBeenCalledWith({ versionId: VERSION, id: SOURCE });
		expect(store.update).toHaveBeenCalledWith(SOURCE, written);
		expect(Object.keys((store.update.mock.calls as unknown[][])[0][1] as object).sort()).toEqual(
			Object.keys(written).sort()
		);
	});

	it('makes a source an uploaded one only with the file that was uploaded for it', async () => {
		const store = {
			...sourceStore(),
			findOneOrFailByWhereOptions: jest.fn(async () => ({ success: true, record: { type: PluginSourceType.CDN } }))
		};
		const service = Object.assign(Object.create(PluginSourceService.prototype), store) as PluginSourceService;
		const withoutFile = { id: SOURCE, type: PluginSourceType.GAUZY };

		await expect(service.updateSource(withoutFile, VERSION)).rejects.toBeInstanceOf(BadRequestException);
		expect(store.update).not.toHaveBeenCalled();

		await service.updateSource({ ...withoutFile, fileKey: 'plugin-2.0.0.zip' }, VERSION);
		expect(store.update).toHaveBeenCalledTimes(1);
	});

	it('does the same from the version route', async () => {
		const store = sourceStore();
		const versions = {
			findOneOrFailByIdString: jest.fn(async () => ({ success: true })),
			findOneOrFailByWhereOptions: jest.fn(async () => ({ success: true })),
			findOneByIdString: jest.fn(async () => ({ id: VERSION })),
			update: jest.fn(async () => undefined)
		};
		const queryRunner = {
			connect: jest.fn(),
			startTransaction: jest.fn(),
			commitTransaction: jest.fn(),
			rollbackTransaction: jest.fn(),
			release: jest.fn()
		};
		const handler = new UpdatePluginVersionCommandHandler(
			versions as never,
			store as never,
			{ createQueryRunner: () => queryRunner } as never
		);

		await handler.execute({
			pluginId: 'plugin-a',
			versionId: VERSION,
			input: { id: VERSION, sources: [described] }
		} as never);

		expect(store.update).toHaveBeenCalledWith(SOURCE, written);
		expect(Object.keys((store.update.mock.calls as unknown[][])[0][1] as object).sort()).toEqual(
			Object.keys(written).sort()
		);
	});
});
