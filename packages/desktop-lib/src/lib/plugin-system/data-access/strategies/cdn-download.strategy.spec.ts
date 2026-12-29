import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { crc32 } from 'node:zlib';
import fetch from 'node-fetch';
import { CdnDownloadStrategy } from './cdn-download.strategy';

jest.mock('node-fetch', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('@gauzy/desktop-core', () => ({
	logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}));

/** An uncompressed zip archive of `files`. */
function zip(files: Record<string, string>): Buffer {
	const locals: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;
	for (const [name, content] of Object.entries(files)) {
		const nameBytes = Buffer.from(name);
		const data = Buffer.from(content);
		const common = Buffer.alloc(26);
		common.writeUInt16LE(20, 0);
		common.writeUInt32LE(crc32(data), 10);
		common.writeUInt32LE(data.length, 14);
		common.writeUInt32LE(data.length, 18);
		common.writeUInt16LE(nameBytes.length, 22);
		const local = Buffer.concat([Buffer.from('PK\u0003\u0004'), common, nameBytes, data]);
		const tail = Buffer.alloc(14);
		tail.writeUInt32LE(offset, 10);
		centrals.push(Buffer.concat([Buffer.from('PK\u0001\u0002\u0014\u0000'), common, tail, nameBytes]));
		locals.push(local);
		offset += local.length;
	}
	const directory = Buffer.concat(centrals);
	const end = Buffer.alloc(18);
	end.writeUInt16LE(centrals.length, 4);
	end.writeUInt16LE(centrals.length, 6);
	end.writeUInt32LE(directory.length, 8);
	end.writeUInt32LE(offset, 12);
	return Buffer.concat([...locals, directory, Buffer.from('PK\u0005\u0006'), end]);
}

describe('CdnDownloadStrategy integrity', () => {
	const archive = zip({ 'plugin/manifest.json': '{"name":"demo"}', 'plugin/index.js': 'module.exports = 1;' });
	const published = `sha384-${createHash('sha384').update(archive).digest('base64')}`;
	const url = 'https://cdn.test/plugin.zip';
	let pluginPath: string;

	const serve = (body: Buffer) => {
		(fetch as unknown as jest.Mock).mockResolvedValue({
			ok: true,
			body: Readable.from([body.subarray(0, 40), body.subarray(40)]),
			headers: { get: () => null }
		});
	};

	beforeEach(async () => {
		pluginPath = await mkdtemp(path.join(tmpdir(), 'gauzy-cdn-plugin-'));
	});

	afterEach(async () => {
		await rm(pluginPath, { recursive: true, force: true });
	});

	it('installs the archive its publisher described', async () => {
		serve(archive);

		const { metadata, pathDirname } = await new CdnDownloadStrategy().execute({ url, pluginPath, integrity: published });

		expect(metadata.name).toBe('demo');
		await expect(readFile(path.join(pathDirname, 'index.js'), 'utf8')).resolves.toBe('module.exports = 1;');
	});

	it('refuses another archive and leaves none of its files behind', async () => {
		serve(zip({ 'plugin/manifest.json': '{"name":"demo"}', 'plugin/index.js': 'module.exports = 2;' }));

		const installed = new CdnDownloadStrategy().execute({ url, pluginPath, integrity: published });

		await expect(installed).rejects.toThrow(/integrity/);
		await expect(readdir(pluginPath)).resolves.toEqual([]);
	});

	it.each([[undefined], [null], ['']])('installs as before when %p is published', async (integrity) => {
		serve(archive);

		await expect(new CdnDownloadStrategy().execute({ url, pluginPath, integrity })).resolves.toMatchObject({
			metadata: { name: 'demo' }
		});
	});
});
