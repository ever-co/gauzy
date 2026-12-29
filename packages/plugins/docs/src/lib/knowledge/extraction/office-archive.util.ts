import * as JSZip from 'jszip';
import { DocsPermanentError } from '../errors';
import { OFFICE_PACKAGE_MAX_TOTAL_BYTES } from './office-package.util';

/**
 * Refuses an office file whose parts expand to an implausible size, before a parser holds them all in memory.
 *
 * `mammoth` and `exceljs` inflate every part whole and cap nothing. The parts are counted through the archive reader
 * both of them open the file with, so what is counted is what they would read, and they are counted while they inflate,
 * because the size an archive states for a part is only a claim. What the file itself weighs is allowed on top of the
 * limit: pictures are stored as they are, and a large file of pictures does not expand.
 *
 * @param buffer The uploaded file bytes.
 * @throws DocsPermanentError when the parts expand past the limit.
 */
export async function assertOfficeArchiveSize(buffer: Buffer): Promise<void> {
	const limit = buffer.length + OFFICE_PACKAGE_MAX_TOTAL_BYTES;
	const archive = await JSZip.loadAsync(buffer);
	const parts = Object.values(archive.files).filter((part) => !part.dir);
	let inflated = 0;

	for (const part of parts) {
		inflated += await countInflatedBytes(part, limit - inflated);

		if (inflated > limit) {
			throw new DocsPermanentError('The file expands to an implausible size and was refused.');
		}
	}
}

/**
 * Counts the bytes of one part without keeping them, and stops as soon as there are more than allowed.
 *
 * @param part The archive part.
 * @param allowed The bytes still allowed.
 * @returns The size of the part, or a number above `allowed` when it was stopped.
 */
function countInflatedBytes(part: JSZip.JSZipObject, allowed: number): Promise<number> {
	return new Promise((resolve, reject) => {
		const stream = part.nodeStream('nodebuffer');
		let size = 0;

		stream.on('data', (chunk: Buffer) => {
			size += chunk.length;

			if (size > allowed) {
				stream.pause();
				resolve(size);
			}
		});
		stream.on('error', reject);
		stream.on('end', () => resolve(size));
	});
}
