/**
 * ever-co/ever-gauzy#11890: a tenant can keep its own Cloudinary account in its settings. Its uploads used those
 * settings, but the URL of each image asset, screenshot and uploaded icon came from the deployment's defaults:
 * `FileStorage` hands out the provider's inner instance, built once with the defaults, and its `url()` and `path()`
 * never read the request's tenant settings.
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

import { AsyncLocalStorage } from 'async_hooks';
import { Readable, Writable } from 'stream';
import { StorageEngine } from 'multer';
import { v2 as cloudinaryV2 } from 'cloudinary';
import { ClsService } from 'nestjs-cls';
import { FileStorageProviderEnum } from '@gauzy/contracts';
import { RequestContext } from '../../context/request-context';
import { FileStorage } from '../file-storage';
import { runWithTenantStorageSettings } from '../tenant-storage-settings';
import { CloudinaryProvider } from './cloudinary.provider';

/** A tenant with a Cloudinary account of its own. */
const tenantWithAccount = {
	fileStorageProvider: FileStorageProviderEnum.CLOUDINARY,
	cloudinary_cloud_name: 'tenant-cloud',
	cloudinary_api_key: 'tenant-key',
	cloudinary_api_secret: 'tenant-secret',
	cloudinary_delivery_url: 'https://cdn.tenant.example.com'
};

/** Another tenant with another account of its own. */
const otherTenantWithAccount = {
	fileStorageProvider: FileStorageProviderEnum.CLOUDINARY,
	cloudinary_cloud_name: 'other-cloud',
	cloudinary_api_key: 'other-key',
	cloudinary_api_secret: 'other-secret'
};

/** A tenant that keeps its files on the deployment's Cloudinary account. */
const tenantWithoutAccount = { fileStorageProvider: FileStorageProviderEnum.CLOUDINARY };

/** The provider every image asset and screenshot URL is built with, as the subscribers get it. */
const cloudinaryProvider = () =>
	new FileStorage().setProvider(FileStorageProviderEnum.CLOUDINARY).getProviderInstance();

describe('CloudinaryProvider: URLs come from the settings of the request tenant (#11890)', () => {
	const originalClsService = RequestContext['clsService'];

	beforeEach(() => {
		RequestContext.setClsService(new ClsService(new AsyncLocalStorage()));
	});

	afterEach(() => {
		RequestContext['clsService'] = originalClsService;
	});

	it('builds the URL of a tenant with its own account from its cloud name and delivery URL', async () => {
		const url = await runWithTenantStorageSettings(tenantWithAccount, () =>
			cloudinaryProvider().url('uploads/images/photo.png')
		);

		expect(url).toBe('https://cdn.tenant.example.com/tenant-cloud/uploads/images/photo.png');
	});

	it("gives a tenant without an account the deployment's URL, after another tenant's request", async () => {
		await runWithTenantStorageSettings(tenantWithAccount, () => cloudinaryProvider().url('uploads/a.png'));

		const url = await runWithTenantStorageSettings(tenantWithoutAccount, () =>
			cloudinaryProvider().url('uploads/b.png')
		);

		expect(url).toBe('https://cdn.deployment.example.com/deployment-cloud/uploads/b.png');
	});

	it('keeps the URLs of two tenants apart when their requests run together', async () => {
		const urls = await Promise.all([
			runWithTenantStorageSettings(tenantWithAccount, () => cloudinaryProvider().url('uploads/a.png')),
			runWithTenantStorageSettings(tenantWithoutAccount, () => cloudinaryProvider().url('uploads/b.png'))
		]);

		expect(urls).toEqual([
			'https://cdn.tenant.example.com/tenant-cloud/uploads/a.png',
			'https://cdn.deployment.example.com/deployment-cloud/uploads/b.png'
		]);
	});

	it('builds path() from the same settings', async () => {
		const tenantPath = await runWithTenantStorageSettings(tenantWithAccount, async () =>
			cloudinaryProvider().path('uploads/a.png')
		);
		const defaultPath = await runWithTenantStorageSettings(tenantWithoutAccount, async () =>
			cloudinaryProvider().path('uploads/b.png')
		);

		expect(tenantPath).toBe('https://cdn.tenant.example.com/tenant-cloud/uploads/a.png');
		expect(defaultPath).toBe('https://cdn.deployment.example.com/deployment-cloud/uploads/b.png');
	});

	it('reads a delivery URL saved without a scheme as https, as the refusal check does', async () => {
		const schemeLess = { ...tenantWithAccount, cloudinary_delivery_url: '  cdn.tenant.example.com ' };

		const url = await runWithTenantStorageSettings(schemeLess, () => cloudinaryProvider().url('uploads/a.png'));

		expect(url).toBe('https://cdn.tenant.example.com/tenant-cloud/uploads/a.png');
	});

	it('keeps a key that is already a URL as it is', async () => {
		const stored = 'https://res.example.com/other-cloud/uploads/c.png';

		const url = await runWithTenantStorageSettings(tenantWithAccount, () => cloudinaryProvider().url(stored));

		expect(url).toBe(stored);
		expect(cloudinaryProvider().path(stored)).toBe(stored);
	});
});

/** The three accounts, as the SDK needs them. */
const tenantAccount = { cloud_name: 'tenant-cloud', api_key: 'tenant-key', api_secret: 'tenant-secret' };
const otherAccount = { cloud_name: 'other-cloud', api_key: 'other-key', api_secret: 'other-secret' };
const deploymentAccount = {
	cloud_name: 'deployment-cloud',
	api_key: 'deployment-key',
	api_secret: 'deployment-secret'
};

describe('CloudinaryProvider: every upload and delete runs on the account of its own request', () => {
	const originalClsService = RequestContext['clsService'];
	const originalCloudinaryUrl = process.env.CLOUDINARY_URL;

	/** What reached Cloudinary, in order: the operation, its options, and the account it ran on. */
	let calls: { operation: string; file: string; options: Record<string, any>; account: Record<string, any> }[];

	/** Records a call as the SDK resolves it: the call's own options, over the configuration the process holds. */
	const record = (operation: string, file: string, options: Record<string, any>) => {
		const { cloud_name, api_key, api_secret } = { ...cloudinaryV2.config(), ...options };
		calls.push({ operation, file, options, account: { cloud_name, api_key, api_secret } });
	};

	/** The recorded calls whose file belongs to `owner`, without their options. */
	const callsOf = (owner: string) =>
		calls
			.filter(({ file }) => file.includes(owner))
			.map(({ operation, file, account }) => ({ operation, file, account }));

	/** Hands one file of a form to the storage engine, as multer does. */
	const receive = (engine: StorageEngine, request: any, originalname = 'photo.png') =>
		new Promise<any>((resolve, reject) => {
			const file = { originalname, stream: Readable.from([Buffer.from('image')]) } as Express.Multer.File;
			engine._handleFile(request, file, (error, info) => (error ? reject(error) : resolve(info)));
		});

	/** Waits until `count` requests have arrived, again and again: their steps then really interleave. */
	const meetingPoint = (count: number) => {
		let waiting: (() => void)[] = [];
		return () =>
			new Promise<void>((resolve) => {
				waiting.push(resolve);
				if (waiting.length === count) {
					const everyone = waiting;
					waiting = [];
					everyone.forEach((go) => go());
				}
			});
	};

	beforeEach(() => {
		calls = [];
		// The configuration the SDK keeps for the whole process, as a fresh process without `CLOUDINARY_URL` has it.
		delete process.env.CLOUDINARY_URL;
		cloudinaryV2.config(true);
		RequestContext.setClsService(new ClsService(new AsyncLocalStorage()));

		jest.spyOn(cloudinaryV2.uploader, 'upload_stream').mockImplementation(((options: any, callback: any) => {
			const key = [options.folder, options.public_id].filter(Boolean).join('/');
			record('upload', key, options);
			let bytes = 0;
			return new Writable({
				write(chunk, _encoding, done) {
					bytes += chunk.length;
					done();
				},
				final(done) {
					callback(undefined, {
						public_id: key,
						bytes,
						url: `http://res.example.com/${key}`,
						secure_url: `https://res.example.com/${key}`
					});
					done();
				}
			});
		}) as any);

		jest.spyOn(cloudinaryV2.uploader, 'destroy').mockImplementation(((file: string, ...rest: any[]) => {
			const callback = rest.pop();
			record('delete', file, rest[0] ?? {});
			callback(undefined, { result: 'ok' });
		}) as any);
	});

	afterEach(() => {
		jest.restoreAllMocks();
		if (originalCloudinaryUrl === undefined) delete process.env.CLOUDINARY_URL;
		else process.env.CLOUDINARY_URL = originalCloudinaryUrl;
		cloudinaryV2.config(true);
		RequestContext['clsService'] = originalClsService;
	});

	it('keeps the accounts apart while a form upload, a server upload and a delete of three tenants interleave', async () => {
		const everyone = meetingPoint(3);

		const request = (owner: string, settings: Record<string, unknown>) =>
			runWithTenantStorageSettings(settings, async () => {
				const engine = new FileStorage().storage({ dest: 'uploads', filename: `${owner}-form` });
				await everyone();
				await receive(engine, RequestContext.currentRequest());

				const provider = cloudinaryProvider();
				await everyone();
				await provider.putFile(Buffer.from('image'), `uploads/${owner}-server`);

				await everyone();
				await provider.deleteFile(`uploads/${owner}-old`);
			});

		await Promise.all([
			request('first', tenantWithAccount),
			request('second', otherTenantWithAccount),
			request('third', tenantWithoutAccount)
		]);

		const expected = (owner: string, account: Record<string, string>) => [
			{ operation: 'upload', file: `uploads/${owner}-form`, account },
			{ operation: 'upload', file: `uploads/${owner}-server`, account },
			{ operation: 'delete', file: `uploads/${owner}-old`, account }
		];
		expect(callsOf('first')).toEqual(expected('first', tenantAccount));
		expect(callsOf('second')).toEqual(expected('second', otherAccount));
		expect(callsOf('third')).toEqual(expected('third', deploymentAccount));
	});

	it('names the account in the options of each call, and leaves the configuration of the process alone', async () => {
		await runWithTenantStorageSettings(tenantWithAccount, async () => {
			const provider = cloudinaryProvider();
			await receive(new FileStorage().storage({ dest: 'uploads' }), RequestContext.currentRequest());
			await provider.putFile(Buffer.from('image'), 'uploads/a');
			await provider.deleteFile('uploads/a');
		});

		expect(calls).toHaveLength(3);
		for (const { options } of calls) {
			expect(options).toMatchObject({ ...tenantAccount, secure: true });
		}
		expect(cloudinaryV2.config()).not.toHaveProperty('cloud_name');
		expect(cloudinaryV2.config()).not.toHaveProperty('api_secret');
	});

	it('deletes a file of a refused form from the account that received it', async () => {
		const engineOf = (settings: Record<string, unknown>) =>
			runWithTenantStorageSettings(settings, async () => new FileStorage().storage({ dest: 'uploads' }));
		const engine = await engineOf(tenantWithAccount);
		await engineOf(otherTenantWithAccount);

		await new Promise<void>((resolve, reject) => {
			const stored = { filename: 'uploads/first' } as Express.Multer.File;
			engine._removeFile({} as any, stored, (error) => (error ? reject(error) : resolve()));
		});

		expect(callsOf('first')).toEqual([{ operation: 'delete', file: 'uploads/first', account: tenantAccount }]);
		expect(calls[0].options).toMatchObject({ invalidate: true });
	});

	it('reads the account from the request of each file when the engine was built before any request', async () => {
		// As the data import does: its engine is an argument of a decorator, evaluated while the module loads.
		const engine = new FileStorage().storage({
			provider: FileStorageProviderEnum.CLOUDINARY,
			dest: 'import',
			filename: (file) => file.originalname
		});

		await receive(engine, { tenantSettings: tenantWithAccount }, 'first.zip');
		await receive(engine, { tenantSettings: otherTenantWithAccount }, 'second.zip');
		await receive(engine, { tenantSettings: {} }, 'third.zip');

		expect(callsOf('first')).toEqual([expect.objectContaining({ account: tenantAccount })]);
		expect(callsOf('second')).toEqual([expect.objectContaining({ account: otherAccount })]);
		expect(callsOf('third')).toEqual([expect.objectContaining({ account: deploymentAccount })]);
	});

	it('uses no account of another tenant when the installation has none', async () => {
		await runWithTenantStorageSettings(tenantWithAccount, async () => {
			new FileStorage().storage({ dest: 'uploads' });
		});

		const provider = new CloudinaryProvider();
		provider.defaultConfig = { ...provider.defaultConfig, cloud_name: '', api_key: '', api_secret: '' };
		await runWithTenantStorageSettings(tenantWithoutAccount, () =>
			provider.putFile(Buffer.from('image'), 'uploads/third')
		);

		expect(calls.map(({ account }) => account)).toEqual([
			{ cloud_name: undefined, api_key: undefined, api_secret: undefined }
		]);
	});

	it("uses the server's CLOUDINARY_URL only for a tenant whose settings name no account", async () => {
		const serverAccount = { cloud_name: 'server-cloud', api_key: 'server-key', api_secret: 'server-secret' };
		process.env.CLOUDINARY_URL = `cloudinary://${serverAccount.api_key}:${serverAccount.api_secret}@${serverAccount.cloud_name}`;
		cloudinaryV2.config(true);

		const provider = new CloudinaryProvider();
		provider.defaultConfig = { ...provider.defaultConfig, cloud_name: '', api_key: '', api_secret: '' };
		for (const [owner, settings] of Object.entries({ first: tenantWithAccount, third: tenantWithoutAccount })) {
			await runWithTenantStorageSettings(settings, async () => {
				await provider.putFile(Buffer.from('image'), `uploads/${owner}`);
				await provider.deleteFile(`uploads/${owner}`);
			});
		}

		expect(callsOf('first').map(({ account }) => account)).toEqual([tenantAccount, tenantAccount]);
		expect(callsOf('third').map(({ account }) => account)).toEqual([serverAccount, serverAccount]);
	});

	it('keeps the names, folders and results of an installation with one account', async () => {
		const [formFile, storedFile] = await runWithTenantStorageSettings(tenantWithoutAccount, async () => {
			const engine = new FileStorage().storage({ dest: 'uploads\\images', filename: 'logo' });
			return [
				await receive(engine, RequestContext.currentRequest(), 'logo.png'),
				await cloudinaryProvider().putFile(Buffer.from('image'), 'uploads\\images\\server')
			];
		});

		expect(calls[0].options).toEqual({
			...deploymentAccount,
			secure: true,
			public_id: 'logo',
			folder: 'uploads/images',
			format: 'png'
		});
		expect(calls[1].options).toEqual({ ...deploymentAccount, secure: true, public_id: 'uploads/images/server' });
		expect(formFile).toEqual({
			path: 'https://res.example.com/uploads/images/logo',
			size: 5,
			filename: 'uploads/images/logo'
		});
		expect(storedFile).toEqual({
			key: 'uploads/images/server',
			size: 5,
			filename: 'uploads/images/server',
			url: 'http://res.example.com/uploads/images/server',
			path: 'https://res.example.com/uploads/images/server'
		});
	});
});
