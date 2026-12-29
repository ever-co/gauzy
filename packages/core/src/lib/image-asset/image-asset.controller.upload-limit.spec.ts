// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../core/entities/internal';

import { ExecutionContext, NestInterceptor, PayloadTooLargeException } from '@nestjs/common';
import { INTERCEPTORS_METADATA } from '@nestjs/common/constants';
import { of } from 'rxjs';
import { Readable } from 'stream';
import { FileStorage, MAX_BUFFERED_FILE_BYTES } from '../core/file-storage';
import { ImageAssetController } from './image-asset.controller';

const MB = 1024 * 1024;
const BOUNDARY = 'gauzy-test-boundary';

/** A multipart upload of a PNG of the given size, sent in pieces as a client sends it. */
function uploadOf(size: number) {
	function* body() {
		yield Buffer.from(
			`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="photo.png"\r\n` +
				'Content-Type: image/png\r\n\r\n'
		);
		for (let left = size; left > 0; left -= MB) {
			yield Buffer.alloc(Math.min(left, MB), 7);
		}
		yield Buffer.from(`\r\n--${BOUNDARY}--\r\n`);
	}
	const request: any = Readable.from(body(), { objectMode: false });
	request.headers = {
		'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
		'transfer-encoding': 'chunked'
	};
	request.params = { folder: 'avatars' };
	return request;
}

/** The stored file is read back whole to check its bytes, so the route bounds what it stores to what it may read. */
describe('ImageAssetController: the size of an uploaded image', () => {
	/** The bytes that reached the storage. */
	let stored: number;

	beforeEach(() => {
		stored = 0;
		jest.spyOn(FileStorage.prototype, 'storage').mockReturnValue({
			_handleFile: (_request: unknown, file: any, callback: (error: unknown, info?: unknown) => void) => {
				file.stream.on('data', (chunk: Buffer) => (stored += chunk.length));
				file.stream.on('end', () => callback(null, { size: stored }));
			},
			_removeFile: (_request: unknown, _file: unknown, callback: (error: unknown) => void) => callback(null)
		} as any);
	});

	afterEach(() => jest.restoreAllMocks());

	async function upload(size: number) {
		const [Interceptor] = Reflect.getMetadata(INTERCEPTORS_METADATA, ImageAssetController.prototype.upload);
		const request = uploadOf(size);
		const context = {
			switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({}) })
		} as unknown as ExecutionContext;
		await (new Interceptor() as NestInterceptor).intercept(context, { handle: () => of('handled') });
		return request.file;
	}

	it('stops an upload larger than the route can read back, with 413', async () => {
		await expect(upload(MAX_BUFFERED_FILE_BYTES + 2 * MB)).rejects.toThrow(PayloadTooLargeException);
		// The parser reads one byte past the limit to tell a file that is too large from one of exactly that size
		expect(stored).toBeLessThanOrEqual(MAX_BUFFERED_FILE_BYTES + 1);
	});

	it('takes a large photo as before', async () => {
		const file = await upload(30 * MB);

		expect(file).toMatchObject({ originalname: 'photo.png', size: 30 * MB });
	});
});
