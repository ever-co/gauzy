import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import * as https from 'https';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import * as tar from 'tar';
import { NpmDownloadStrategy } from './npm-download.strategy';

jest.mock('https', () => ({ get: jest.fn() }));
jest.mock('@gauzy/desktop-core', () => ({
	logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}));

describe('NpmDownloadStrategy', () => {
	const registry = { privateURL: 'https://registry.test', authToken: 'registry-token' };
	const get = https.get as unknown as jest.Mock;
	let work: string;
	let pluginPath: string;
	let tarball: Buffer;
	let requests: { url: string; authorization?: string }[];

	/** Answers the package description from the registry and `tarball` from wherever `dist.tarball` points. */
	const serve = (dist: { tarball: string; integrity?: string }) => {
		requests = [];
		get.mockImplementation((url: string, options: any, answer: (response: any) => void) => {
			requests.push({ url, authorization: options.headers?.Authorization });
			let body = tarball;
			if (url !== dist.tarball) {
				body = Buffer.from(JSON.stringify({ versions: { '1.0.0': { dist } } }));
			}
			answer(Object.assign(Readable.from([body]), { statusCode: 200 }));
			return { on: jest.fn() };
		});
	};
	const install = () =>
		new NpmDownloadStrategy().execute({ registry, pluginPath, pkg: { name: 'demo-plugin', version: '1.0.0' } });
	const integrityOf = (data: Buffer) => `sha512-${createHash('sha512').update(data).digest('base64')}`;

	beforeEach(async () => {
		work = await mkdtemp(path.join(tmpdir(), 'gauzy-npm-plugin-'));
		pluginPath = path.join(work, 'plugins');
		await mkdir(path.join(work, 'source', 'package'), { recursive: true });
		await writeFile(path.join(work, 'source', 'package', 'manifest.json'), '{"name":"demo"}');
		const file = path.join(work, 'demo-plugin.tgz');
		await tar.create({ file, gzip: true, cwd: path.join(work, 'source'), portable: true }, ['package/manifest.json']);
		tarball = await readFile(file);
	});

	afterEach(async () => {
		await rm(work, { recursive: true, force: true });
	});

	it('installs the tarball its registry describes, with the token of that registry', async () => {
		serve({ tarball: 'https://registry.test/demo-plugin/-/demo-plugin-1.0.0.tgz', integrity: integrityOf(tarball) });

		await expect(install()).resolves.toMatchObject({ metadata: { name: 'demo' } });

		expect(requests.map(({ authorization }) => authorization)).toEqual([
			'Bearer registry-token',
			'Bearer registry-token'
		]);
	});

	it('downloads a tarball hosted elsewhere without the token of the registry', async () => {
		serve({ tarball: 'https://files.test/demo-plugin-1.0.0.tgz' });

		await expect(install()).resolves.toMatchObject({ metadata: { name: 'demo' } });

		expect(requests).toEqual([
			{ url: 'https://registry.test/demo-plugin', authorization: 'Bearer registry-token' },
			{ url: 'https://files.test/demo-plugin-1.0.0.tgz', authorization: undefined }
		]);
	});

	it('refuses a tarball that is not the one its registry describes, and extracts nothing', async () => {
		serve({
			tarball: 'https://registry.test/demo-plugin/-/demo-plugin-1.0.0.tgz',
			integrity: integrityOf(Buffer.from('other tarball'))
		});

		await expect(install()).rejects.toThrow(/integrity/);
		await expect(readdir(pluginPath)).resolves.toEqual([]);
	});
});
