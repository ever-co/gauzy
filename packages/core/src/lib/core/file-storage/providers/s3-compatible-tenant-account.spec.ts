/**
 * The S3, Wasabi and DigitalOcean providers are shared by every tenant, and so is the cache of their clients. Each call
 * has to use the keys and the bucket of the tenant it is made for, also when two tenants store files together.
 *
 * The clients are the real ones. Only `send` is replaced, so that each test reads the keys and the bucket of a call.
 */
jest.mock('@gauzy/config', () => {
	const actual = jest.requireActual('@gauzy/config');
	const account = {
		accessKeyId: 'deployment-key',
		secretAccessKey: 'deployment-secret',
		region: 'us-east-1',
		serviceUrl: 'https://s3.deployment.example.com',
		s3: { bucket: 'deployment-bucket', forcePathStyle: false }
	};
	return {
		...actual,
		environment: { ...actual.environment, awsConfig: account, wasabi: account, digitalOcean: account }
	};
});

/**
 * Importing the file storage reaches `core/entities/internal` and the decorator graph. Loading that graph FIRST
 * matches the application boot order (see employee.entity.spec.ts).
 */
import '../../entities/internal';

import { AsyncLocalStorage } from 'node:async_hooks';
import { Readable } from 'node:stream';
import { S3Client } from '@aws-sdk/client-s3';
import type { StorageEngine } from 'multer';
import { ClsService } from 'nestjs-cls';
import { FileStorageProviderEnum } from '@gauzy/contracts';
import { RequestContext } from '../../context/request-context';
import { FileStorage } from '../file-storage';
import { runWithTenantStorageSettings } from '../tenant-storage-settings';

/** A call as the storage service receives it. The first folder of the file names the tenant the call is made for. */
interface SentCall {
	command: string;
	madeFor: string;
	accessKeyId: string;
	bucket: string;
}

/** Lets the other tenant's request run. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

const accountOf = (tenant: string) => ({ accessKeyId: `${tenant}-key`, bucket: `${tenant}-bucket` });

describe.each([
	{
		provider: FileStorageProviderEnum.S3,
		settingsOf: (tenant: string) => ({
			aws_access_key_id: `${tenant}-key`,
			aws_secret_access_key: `${tenant}-secret`,
			aws_bucket: `${tenant}-bucket`
		})
	},
	{
		provider: FileStorageProviderEnum.WASABI,
		settingsOf: (tenant: string) => ({
			wasabi_aws_access_key_id: `${tenant}-key`,
			wasabi_aws_secret_access_key: `${tenant}-secret`,
			wasabi_aws_bucket: `${tenant}-bucket`
		})
	},
	{
		provider: FileStorageProviderEnum.DIGITALOCEAN,
		settingsOf: (tenant: string) => ({
			digitalocean_access_key_id: `${tenant}-key`,
			digitalocean_secret_access_key: `${tenant}-secret`,
			digitalocean_s3_bucket: `${tenant}-bucket`
		})
	}
])('$provider provider: each call uses the account of the tenant it is made for', ({ provider, settingsOf }) => {
	const originalClsService = RequestContext['clsService'];
	let sent: SentCall[];

	const tenantSettings = (tenant: string) => ({ fileStorageProvider: provider, ...settingsOf(tenant) });
	const storageProvider = () => new FileStorage().setProvider(provider).getProviderInstance();

	/** Prepares an upload route as the interceptors do, then hands it the file as multer does when its part arrives. */
	const uploadFile = async (folder: string) => {
		const engine = new FileStorage().storage({
			dest: () => folder,
			filename: () => 'photo.png',
			prefix: 'file',
			provider
		}) as StorageEngine;
		await turn();

		const file: any = { fieldname: 'file', originalname: 'photo.png', stream: Readable.from([Buffer.from('abc')]) };
		await new Promise<void>((resolve, reject) => {
			engine._handleFile(RequestContext.currentRequest(), file, (error) => {
				if (error) {
					reject(error);
					return;
				}
				resolve();
			});
		});
	};

	/** Every call a tenant's request can make, with room for another request between any two of them. */
	const makeEveryCall = async (folder: string) => {
		await uploadFile(folder);
		await turn();
		await storageProvider().putFile('abc' as any, `${folder}/put.png`);
		await turn();
		await storageProvider().getFile(`${folder}/put.png`);
		await turn();
		await storageProvider().deleteFile(`${folder}/put.png`);
	};

	beforeEach(() => {
		RequestContext.setClsService(new ClsService(new AsyncLocalStorage()));
		sent = [];
		jest.spyOn(S3Client.prototype, 'send').mockImplementation(async function (this: S3Client, command: any) {
			const { Bucket, Key } = command.input;
			const { accessKeyId } = await this.config.credentials();
			sent.push({
				command: command.constructor.name,
				madeFor: Key.split('/')[0],
				accessKeyId,
				bucket: Bucket
			});
			await turn();
			return { ContentLength: 3, Body: Readable.from(['abc']) };
		} as any);
	});

	afterEach(() => {
		jest.restoreAllMocks();
		RequestContext['clsService'] = originalClsService;
	});

	const callsFor = (tenant: string) => sent.filter(({ madeFor }) => madeFor === tenant);

	/** The upload, the write with its size check, the read and the removal of one tenant. */
	const everyCallOf = (tenant: string) =>
		['PutObjectCommand', 'PutObjectCommand', 'HeadObjectCommand', 'GetObjectCommand', 'DeleteObjectCommand'].map(
			(command) => ({ command, madeFor: tenant, ...accountOf(tenant) })
		);

	it('keeps two tenants apart when they store, read and delete files together', async () => {
		await Promise.all([
			runWithTenantStorageSettings(tenantSettings('alpha'), () => makeEveryCall('alpha')),
			runWithTenantStorageSettings(tenantSettings('beta'), () => makeEveryCall('beta'))
		]);

		expect(callsFor('alpha')).toEqual(everyCallOf('alpha'));
		expect(callsFor('beta')).toEqual(everyCallOf('beta'));
	});

	it("uses the installation's account for a tenant without one, while another tenant stores files", async () => {
		await Promise.all([
			runWithTenantStorageSettings(tenantSettings('alpha'), () => makeEveryCall('alpha')),
			runWithTenantStorageSettings({ fileStorageProvider: provider }, () => makeEveryCall('deployment'))
		]);

		expect(callsFor('alpha')).toEqual(everyCallOf('alpha'));
		expect(callsFor('deployment')).toEqual(everyCallOf('deployment'));
	});
});
