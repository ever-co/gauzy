/**
 * A tenant can keep its own Cloudinary account in its settings. The account was written into the SDK's configuration,
 * which is one object for the whole process, and only when an upload route was prepared: every call then used the
 * account of the last tenant that prepared one. Each call now names the account of the tenant it is made for.
 *
 * The SDK is the real one. Only its HTTPS request is replaced, so that each test reads the account that leaves.
 */
jest.mock('@gauzy/config', () => {
	const actual = jest.requireActual('@gauzy/config');
	return {
		...actual,
		environment: {
			...actual.environment,
			cloudinary: {
				cloud_name: 'deployment-cloud',
				api_key: 'deployment-key',
				api_secret: 'deployment-secret',
				secure: true,
				delivery_url: 'https://cdn.deployment.example.com'
			}
		}
	};
});

/**
 * Importing the file storage reaches `core/entities/internal` and the decorator graph. Loading that graph FIRST
 * matches the application boot order (see employee.entity.spec.ts).
 */
import '../../entities/internal';

import { AsyncLocalStorage } from 'node:async_hooks';
import { Readable, Writable } from 'node:stream';
import axios from 'axios';
import { v2 as cloudinaryV2 } from 'cloudinary';
import type { StorageEngine } from 'multer';
import { ClsService } from 'nestjs-cls';
import { FileStorageProviderEnum } from '@gauzy/contracts';
import { RequestContext } from '../../context/request-context';
import { FileStorage } from '../file-storage';
import { runWithTenantStorageSettings } from '../tenant-storage-settings';

/** The module object the SDK calls, which an `import * as` would copy. */
const https = jest.requireActual('https');

/** The settings of a tenant that has a Cloudinary account of its own. */
const settingsOf = (name: string) => ({
	fileStorageProvider: FileStorageProviderEnum.CLOUDINARY,
	cloudinary_cloud_name: `${name}-cloud`,
	cloudinary_api_key: `${name}-key`,
	cloudinary_api_secret: `${name}-secret`,
	cloudinary_delivery_url: `https://cdn.${name}.example.com`
});

/** A tenant that keeps its files on the installation's Cloudinary account. */
const withoutAccount = { fileStorageProvider: FileStorageProviderEnum.CLOUDINARY };

/** A call as Cloudinary receives it. The first folder of the file names the tenant the call is made for. */
interface ReceivedCall {
	action: string;
	madeFor: string;
	account: string;
}

const OWNERS = ['alpha', 'beta', 'deployment'];
let received: ReceivedCall[];
let bodies: string[];

/** The fields of a multipart body, without the file. */
const fieldsOf = (body: string): Record<string, string> => {
	const parts = body.matchAll(/name="(\w+)"\r\n\r\n([^\r]*)\r\n/g);
	return Object.fromEntries([...parts].map(([, name, value]) => [name, value]));
};

/** The owner of the account a call was made with: its cloud, its key and its signature have to agree. */
const accountOf = (cloudName: string, fields: Record<string, string>): string => {
	const { api_key, signature, ...signed } = fields;
	const owner = OWNERS.find((name) => {
		const isCloud = cloudName === `${name}-cloud`;
		const isKey = api_key === `${name}-key`;
		const isSecret = signature === cloudinaryV2.utils.api_sign_request(signed, `${name}-secret`);
		return isCloud && isKey && isSecret;
	});
	return owner ?? `mixed: ${cloudName}, ${api_key}`;
};

/** Stands for the HTTPS request of the SDK: keeps what is written to it, then answers as Cloudinary does. */
class CapturedRequest extends Writable {
	private readonly chunks: Buffer[] = [];

	constructor(
		private readonly path: string,
		private readonly answer: (response: Readable) => void
	) {
		super();
	}

	setTimeout(): this {
		return this;
	}

	_write(chunk: Buffer, _encoding: BufferEncoding, callback: () => void): void {
		this.chunks.push(Buffer.from(chunk));
		callback();
	}

	_final(callback: () => void): void {
		const body = Buffer.concat(this.chunks).toString('utf8');
		const fields = fieldsOf(body);
		const [, , cloudName, , action] = this.path.split('/');
		const publicId = [fields.folder, fields.public_id].filter(Boolean).join('/');

		bodies.push(body);
		received.push({ action, madeFor: publicId.split('/')[0], account: accountOf(cloudName, fields) });

		const content = JSON.stringify({ public_id: publicId, bytes: 3, url: 'http://a', secure_url: 'https://a' });
		const response = Object.assign(Readable.from([content]), { statusCode: 200 });
		callback();
		this.answer(response);
	}
}

/** Lets the other tenant's request run. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

const cloudinaryProvider = () =>
	new FileStorage().setProvider(FileStorageProviderEnum.CLOUDINARY).getProviderInstance();

/** An upload route as the interceptors prepare it, with the request multer hands to its storage engine. */
const uploadRoute = (folder: string) => ({
	engine: new FileStorage().storage({
		dest: () => folder,
		filename: () => 'photo',
		prefix: 'file',
		provider: FileStorageProviderEnum.CLOUDINARY
	}) as StorageEngine,
	request: RequestContext.currentRequest()
});

/** What multer does when the part of a file arrives. */
const storeFile = ({ engine, request }: ReturnType<typeof uploadRoute>) =>
	new Promise<any>((resolve, reject) => {
		const file: any = { originalname: 'photo.png', stream: Readable.from([Buffer.from('abc')]) };
		engine._handleFile(request, file, (error, info) => {
			if (error) {
				reject(error);
				return;
			}
			resolve({ ...file, ...info });
		});
	});

/** What multer does with a stored file when it refuses the rest of the upload. */
const removeStoredFile = ({ engine, request }: ReturnType<typeof uploadRoute>, file: any) =>
	new Promise<void>((resolve) => {
		engine._removeFile(request, file, () => resolve());
	});

/** Every call a tenant's request can make, with room for another request between any two of them. */
const makeEveryCall = async (folder: string) => {
	const route = uploadRoute(folder);
	await turn();
	const stored = await storeFile(route);
	await turn();
	await cloudinaryProvider().putFile(Buffer.from('abc'), `${folder}/put`);
	await turn();
	await cloudinaryProvider().deleteFile(`${folder}/put`);
	await turn();
	await removeStoredFile(route, stored);
};

const EVERY_ACTION = ['destroy', 'destroy', 'upload', 'upload'];

const actionsFor = (tenant: string) =>
	received
		.filter(({ madeFor }) => madeFor === tenant)
		.map(({ action }) => action)
		.sort();

describe('CloudinaryProvider: each call uses the account of the tenant it is made for', () => {
	const originalClsService = RequestContext['clsService'];

	beforeEach(() => {
		RequestContext.setClsService(new ClsService(new AsyncLocalStorage()));
		received = [];
		bodies = [];
		jest.spyOn(https, 'request').mockImplementation(
			(options: any, answer: any) => new CapturedRequest(options.path, answer)
		);
	});

	afterEach(() => {
		jest.restoreAllMocks();
		RequestContext['clsService'] = originalClsService;
	});

	it('keeps two tenants apart when their uploads and deletions run together', async () => {
		await Promise.all([
			runWithTenantStorageSettings(settingsOf('alpha'), () => makeEveryCall('alpha')),
			runWithTenantStorageSettings(settingsOf('beta'), () => makeEveryCall('beta'))
		]);

		expect(received.filter(({ madeFor, account }) => madeFor !== account)).toEqual([]);
		expect(actionsFor('alpha')).toEqual(EVERY_ACTION);
		expect(actionsFor('beta')).toEqual(EVERY_ACTION);
	});

	it('stores a file with the account of its request when another upload was prepared before it arrived', async () => {
		const first = await runWithTenantStorageSettings(settingsOf('alpha'), async () => uploadRoute('alpha'));
		const second = await runWithTenantStorageSettings(settingsOf('beta'), async () => uploadRoute('beta'));

		await storeFile(first);
		await storeFile(second);

		expect(received).toEqual([
			{ action: 'upload', madeFor: 'alpha', account: 'alpha' },
			{ action: 'upload', madeFor: 'beta', account: 'beta' }
		]);
	});

	it('stores a file with the account of its request on a route prepared when the API starts', async () => {
		const { engine } = uploadRoute('alpha');
		const { request } = await runWithTenantStorageSettings(settingsOf('alpha'), async () => uploadRoute('alpha'));
		await runWithTenantStorageSettings(settingsOf('beta'), async () => uploadRoute('beta'));

		await storeFile({ engine, request });

		expect(received).toEqual([{ action: 'upload', madeFor: 'alpha', account: 'alpha' }]);
	});

	it("uses the installation's account for a tenant without one, after another tenant's upload", async () => {
		await runWithTenantStorageSettings(settingsOf('alpha'), () => makeEveryCall('alpha'));
		await runWithTenantStorageSettings(withoutAccount, async () => {
			await cloudinaryProvider().putFile(Buffer.from('abc'), 'deployment/put');
			await cloudinaryProvider().deleteFile('deployment/put');
			await makeEveryCall('deployment');
		});

		expect(received.filter(({ madeFor, account }) => madeFor !== account)).toEqual([]);
		expect(actionsFor('deployment')).toEqual(['destroy', ...EVERY_ACTION, 'upload']);
	});

	it("uses the installation's account outside a request", async () => {
		await cloudinaryProvider().putFile(Buffer.from('abc'), 'deployment/put');
		await cloudinaryProvider().deleteFile('deployment/put');

		expect(received).toEqual([
			{ action: 'upload', madeFor: 'deployment', account: 'deployment' },
			{ action: 'destroy', madeFor: 'deployment', account: 'deployment' }
		]);
	});

	it('refuses the call when neither the tenant nor the installation has an account, whoever came before', async () => {
		await runWithTenantStorageSettings(settingsOf('alpha'), () => makeEveryCall('alpha'));
		const provider: any = cloudinaryProvider();
		jest.replaceProperty(provider, 'defaultConfig', {
			...provider.defaultConfig,
			cloud_name: '',
			api_key: '',
			api_secret: ''
		});
		received = [];

		await runWithTenantStorageSettings(withoutAccount, async () => {
			await expect(provider.putFile(Buffer.from('abc'), 'none/put')).rejects.toBeDefined();
			await expect(provider.deleteFile('none/put')).rejects.toBeDefined();
		});

		expect(received).toEqual([]);
	});

	it('never sends the secret itself', async () => {
		await runWithTenantStorageSettings(settingsOf('alpha'), () => makeEveryCall('alpha'));

		expect(bodies).toHaveLength(EVERY_ACTION.length);
		expect(bodies.filter((body) => body.includes('alpha-secret'))).toEqual([]);
	});

	it('reads the files of two tenants from their own delivery URL when their requests run together', async () => {
		const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: Buffer.from('abc') });

		await Promise.all([
			runWithTenantStorageSettings(settingsOf('alpha'), () => cloudinaryProvider().getFile('a.png')),
			runWithTenantStorageSettings(settingsOf('beta'), () => cloudinaryProvider().getFile('b.png'))
		]);

		expect(get.mock.calls.map(([url]) => url).sort()).toEqual([
			'https://cdn.alpha.example.com/alpha-cloud/a.png',
			'https://cdn.beta.example.com/beta-cloud/b.png'
		]);
	});
});
