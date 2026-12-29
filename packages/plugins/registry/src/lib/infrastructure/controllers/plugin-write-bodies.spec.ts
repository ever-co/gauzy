/**
 * `PATCH /plugins/:id` stated its body as a `Partial`, which the validation pipe cannot name a class for, so any body
 * reached the handler. Where an uploaded file is stored could be stated there too, although the file of a source is
 * served to every installer and deleted with the source. The bodies are read here as the routes read them.
 */
const mockPipes = new Map<string, object>();
jest.mock('@gauzy/core', () => {
	class BaseEntity {}
	const known: Record<string, unknown> = {
		BaseEntity,
		TenantBaseEntity: BaseEntity,
		TenantOrganizationBaseEntity: BaseEntity,
		TenantOrganizationBaseDTO: BaseEntity,
		BaseQueryDTO: BaseEntity,
		MikroOrmBaseEntityRepository: class {},
		FileStorageFactory: { create: () => ({}) },
		RequestContext: {},
		UseValidationPipe: (options: object) => (_target: object, key: string) => {
			mockPipes.set(key, options);
		}
	};
	// Every other export is a decorator, a guard or a pipe of the route.
	return new Proxy(known, { get: (exports, name: string) => exports[name] ?? (() => () => undefined) });
});
jest.mock('../../application', () => new Proxy({}, { get: () => class {} }));
jest.mock('../../core', () => ({ LazyAnyFileInterceptor: () => class {}, PluginOwnerGuard: class {} }));
jest.mock('../../domain', () => new Proxy({}, { get: () => class {} }));
jest.mock('../storage', () => ({ GauzyStorageProvider: class {}, UploadedPluginStorage: () => () => undefined }));

import { PluginOSArch, PluginOSType, PluginSourceType, PluginStatus, PluginType } from '@gauzy/contracts';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { PluginManagementController } from './plugin-management.controller';

type Route = 'create' | 'update' | 'partialUpdate';

const PLUGIN = '11111111-1111-4111-8111-111111111111';
const VERSION = '22222222-2222-4222-8222-222222222222';
const SOURCE = '33333333-3333-4333-8333-333333333333';
const STORED_FILE = ['fileKey', 'filePath', 'storageProvider'];

/** Reads a body with the pipe and the body type the route states. */
async function read(route: Route, body: object): Promise<any> {
	const parameters: Array<new () => object> = Reflect.getMetadata(
		'design:paramtypes',
		PluginManagementController.prototype,
		route
	);
	const metatype = parameters[route === 'create' ? 0 : 1];
	return new ValidationPipe(mockPipes.get(route)).transform(body, { type: 'body', metatype });
}

const source = (type: PluginSourceType) => ({
	id: SOURCE,
	type,
	operatingSystem: PluginOSType.UNIVERSAL,
	architecture: PluginOSArch.X64,
	url: 'https://cdn.example.com/plugin.js',
	fileName: 'plugin.zip',
	fileKey: 'file-of-another-plugin.zip',
	filePath: '/srv/files/file-of-another-plugin.zip',
	storageProvider: 'LOCAL'
});

const plugin = (type: PluginSourceType) => ({
	id: PLUGIN,
	name: 'Clock',
	type: PluginType.DESKTOP,
	status: PluginStatus.ACTIVE,
	version: { id: VERSION, number: '1.0.0', changelog: 'First', sources: [source(type)] }
});

/** The body of a route: a new plugin has no ids yet. */
function bodyOf(route: Route, type: PluginSourceType): any {
	const body: any = plugin(type);
	if (route === 'create') {
		delete body.id;
		delete body.version.id;
		delete body.version.sources[0].id;
	}
	return body;
}

describe('the body of a partial plugin update', () => {
	it('is accepted with one field, and without any id', async () => {
		expect(await read('partialUpdate', { description: 'Shows the time' })).toEqual({ description: 'Shows the time' });
		expect(await read('partialUpdate', { version: { changelog: 'Fixed' } })).toEqual({
			version: { changelog: 'Fixed' }
		});
	});

	it('is accepted when a client sends back the plugin it read, without the fields that are not its to set', async () => {
		const sent = { ...plugin(PluginSourceType.CDN), downloadCount: 900, uploadedBy: { id: PLUGIN } };

		const body = await read('partialUpdate', sent);

		expect(body).toMatchObject({ name: 'Clock', version: { number: '1.0.0', sources: [{ id: SOURCE }] } });
		expect(body).not.toHaveProperty('downloadCount');
		expect(body).not.toHaveProperty('uploadedBy');
	});

	it.each([
		['a name that is no text', { name: { like: 'Clock' } }],
		['a status that does not exist', { status: 'NOPE' }],
		['a version number that is none', { version: { number: 'latest' } }],
		['a source of no known id', { version: { sources: [{ id: 'all', type: PluginSourceType.CDN }] } }]
	])('is refused with %s', async (_label, body) => {
		await expect(read('partialUpdate', body)).rejects.toBeInstanceOf(BadRequestException);
	});
});

describe.each<Route>(['create', 'update', 'partialUpdate'])('the sources in the body of %s', (route) => {
	it('do not say where an uploaded file is stored', async () => {
		const body = await read(route, bodyOf(route, PluginSourceType.GAUZY));
		const [described] = body.version.sources;

		expect(described).toMatchObject({ type: PluginSourceType.GAUZY, fileName: 'plugin.zip' });
		for (const field of [...STORED_FILE, 'url']) {
			expect(described[field]).toBeUndefined();
		}
	});

	it('keep the address of a source that is not uploaded', async () => {
		const body = await read(route, bodyOf(route, PluginSourceType.CDN));
		const [described] = body.version.sources;

		expect(described.url).toBe('https://cdn.example.com/plugin.js');
		for (const field of STORED_FILE) {
			expect(described[field]).toBeUndefined();
		}
	});
});
