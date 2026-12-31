import 'reflect-metadata';

/** Options the upload interceptor handed to `FileStorage.storage()`, with the tenant they were asked for. */
const mockStorageOptions: any[] = [];
/** Where the interceptor stored each upload. */
const mockStoredIn: string[] = [];
/** The tenant of the current request; empty while the application starts. */
let mockTenant = '';

jest.mock('../../shared/guards', () => ({
	PermissionGuard: class PermissionGuard {},
	TenantPermissionGuard: class TenantPermissionGuard {}
}));
jest.mock('../../shared/decorators', () => ({ Permissions: () => () => undefined }));
jest.mock('../../core/context', () => ({
	RequestContext: { currentTenantId: () => 'a0000000-0000-4000-8000-00000000000a' }
}));
jest.mock('../../core/file-storage', () => ({
	archiveUploadFileFilter: (_request: unknown, _file: unknown, accept: (error: unknown, take: boolean) => void) => {
		accept(null, true);
	},
	UploadedFileStorage: () => () => undefined,
	FileStorage: class FileStorage {
		storage(options: unknown) {
			mockStorageOptions.push(options);
			const storage = `storage of ${mockTenant || 'the installation'}`;
			return {
				_handleFile: (_request: unknown, file: any, callback: (error: unknown, info?: unknown) => void) => {
					mockStoredIn.push(storage);
					file.stream.on('end', () => callback(null, {}));
					file.stream.resume();
				},
				_removeFile: (_request: unknown, _file: unknown, callback: (error: unknown) => void) => callback(null)
			};
		}
	}
}));
jest.mock('../import-history', () => ({
	ImportHistoryCreateCommand: class ImportHistoryCreateCommand {
		constructor(public readonly input: any) {}
	}
}));
jest.mock('./import.service', () => ({ ImportService: class ImportService {} }));
jest.mock('./import-archive-file-name', () => ({
	generateImportArchiveFileName: () => '.import-00000000-0000-4000-8000-000000000000.zip'
}));

import { ImportStatusEnum, ImportTypeEnum } from '@gauzy/contracts';
import { ExecutionContext, NestInterceptor } from '@nestjs/common';
import { INTERCEPTORS_METADATA } from '@nestjs/common/constants';
import { Readable } from 'node:stream';
import { of } from 'rxjs';
import { ImportController } from './import.controller';

const EXTRACT_PATH = '/tmp/gauzy-import-abc123';
const KEY = 'import/import-1757000000-123.zip';

/**
 * The extracted CSVs are a full tenant data dump, and until this fix they were written into a
 * directory `ServeStaticModule` publishes unauthenticated at `/public/import/csv/`. The cleanup sat
 * inside the `try`, after the calls that throw, so ANY failed import left that dump downloadable
 * forever (GHSA-g235-c4fm-4fc7).
 */
describe('ImportController', () => {
	const buildService = () => ({
		createExtractDirectory: jest.fn(async () => EXTRACT_PATH),
		unzipAndParse: jest.fn(async () => undefined),
		addCurrentUserToImportedOrganizations: jest.fn(async () => undefined),
		removeExtractedFiles: jest.fn(async () => undefined)
	});

	const file = { key: KEY, originalname: 'archive.zip', size: 2048 } as any;

	/** Sends an archive through the upload interceptor of the route, as a request of the tenant. */
	async function upload(tenant: string): Promise<void> {
		mockTenant = tenant;
		const boundary = 'archive-boundary';
		const headers = 'Content-Disposition: form-data; name="file"; filename="archive.zip"\r\n';
		const request: any = Readable.from([Buffer.from(`--${boundary}\r\n${headers}\r\nPK\r\n--${boundary}--\r\n`)]);
		request.headers = {
			'content-type': `multipart/form-data; boundary=${boundary}`,
			'transfer-encoding': 'chunked'
		};
		const context = {
			switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({}) })
		} as unknown as ExecutionContext;
		const [Interceptor] = Reflect.getMetadata(INTERCEPTORS_METADATA, ImportController.prototype.parse);
		await (new Interceptor() as NestInterceptor).intercept(context, { handle: () => of(undefined) });
	}

	beforeEach(() => {
		mockStoredIn.length = 0;
	});

	it('stores each upload in the storage of its tenant, where the import reads it', async () => {
		await upload('tenant-a');
		await upload('tenant-b');

		expect(mockStoredIn).toEqual(['storage of tenant-a', 'storage of tenant-b']);
	});

	it('stores the upload under an unguessable, unserved name instead of the provider default', async () => {
		await upload('tenant-a');

		// The default `import-<unix-seconds>-<0..999>.zip` under `/public/import/` is enumerable.
		const [options] = mockStorageOptions;
		expect(options.dest).toBe('import');
		expect(typeof options.filename).toBe('function');
		expect(options.filename({ originalname: 'dump.zip' }, 'zip')).toBe('.import-00000000-0000-4000-8000-000000000000.zip');
	});

	it('imports, then removes the extracted files and KEEPS the archive for re-download', async () => {
		const service = buildService();
		const commandBus = { execute: jest.fn(async (command: any) => command.input) };
		const controller = new ImportController(service as any, commandBus as any);

		const history = await controller.parse({ importType: ImportTypeEnum.MERGE }, file);

		expect(service.unzipAndParse).toHaveBeenCalledWith(EXTRACT_PATH, KEY, false);
		expect(service.addCurrentUserToImportedOrganizations).toHaveBeenCalledWith(EXTRACT_PATH);
		expect(service.removeExtractedFiles).toHaveBeenCalledWith(EXTRACT_PATH);
		expect(history.status).toBe(ImportStatusEnum.SUCCESS);
		// The history row keeps the key; the archive behind it is served by the authorized route.
		expect(history.path).toBe(KEY);
	});

	it('does not call an import complete that left rows out', async () => {
		const service = buildService();
		service.unzipAndParse = jest.fn(async () => 2);
		const commandBus = { execute: jest.fn(async (command: any) => command.input) };
		const controller = new ImportController(service as any, commandBus as any);

		const history = await controller.parse({ importType: ImportTypeEnum.MERGE }, file);

		expect(history.status).toBe(ImportStatusEnum.FAILED);
		expect(service.addCurrentUserToImportedOrganizations).toHaveBeenCalledWith(EXTRACT_PATH);
	});

	it('still removes the extracted files when the import throws', async () => {
		const service = buildService();
		service.unzipAndParse = jest.fn(async () => {
			throw new Error('malformed archive');
		});
		const commandBus = { execute: jest.fn(async (command: any) => command.input) };
		const controller = new ImportController(service as any, commandBus as any);

		const history = await controller.parse({ importType: ImportTypeEnum.CLEAN }, file);

		expect(history.status).toBe(ImportStatusEnum.FAILED);
		expect(service.removeExtractedFiles).toHaveBeenCalledWith(EXTRACT_PATH);
	});

	it('still removes the extracted files when adding the user to the organizations throws', async () => {
		const service = buildService();
		service.addCurrentUserToImportedOrganizations = jest.fn(async () => {
			throw new Error('organization.csv is missing');
		});
		const commandBus = { execute: jest.fn(async (command: any) => command.input) };
		const controller = new ImportController(service as any, commandBus as any);

		const history = await controller.parse({ importType: ImportTypeEnum.MERGE }, file);

		expect(history.status).toBe(ImportStatusEnum.FAILED);
		expect(service.removeExtractedFiles).toHaveBeenCalledWith(EXTRACT_PATH);
	});

	it('records a FAILED history even if no directory was ever created', async () => {
		const service = buildService();
		service.createExtractDirectory = jest.fn(async () => {
			throw new Error('read-only file system');
		});
		const commandBus = { execute: jest.fn(async (command: any) => command.input) };
		const controller = new ImportController(service as any, commandBus as any);

		const history = await controller.parse({ importType: ImportTypeEnum.MERGE }, file);

		expect(history.status).toBe(ImportStatusEnum.FAILED);
		expect(service.removeExtractedFiles).toHaveBeenCalledWith(undefined);
	});

	it('gives concurrent imports their own extraction directories', async () => {
		const service = buildService();
		let counter = 0;
		service.createExtractDirectory = jest.fn(async () => `/tmp/gauzy-import-${++counter}`);
		service.unzipAndParse = jest.fn(async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
		});
		const commandBus = { execute: jest.fn(async (command: any) => command.input) };
		const controller = new ImportController(service as any, commandBus as any);

		await Promise.all([
			controller.parse({ importType: ImportTypeEnum.MERGE }, { ...file, key: 'import/a.zip' }),
			controller.parse({ importType: ImportTypeEnum.MERGE }, { ...file, key: 'import/b.zip' })
		]);

		const extracted = service.unzipAndParse.mock.calls.map((call: any[]) => call[0]);
		expect(new Set(extracted).size).toBe(2);

		// Each request removes its OWN directory — the shared field used to make one request's
		// cleanup delete the other's in-progress extraction.
		const removed = service.removeExtractedFiles.mock.calls.map((call: any[]) => call[0]).sort();
		expect(removed).toEqual([...extracted].sort());
	});
});
