import * as JSZip from 'jszip';
import { DocsPermanentError } from '../errors';
import { createDocxFixture } from './__fixtures__/docx.fixture';
import { createMultiSheetXlsx } from './__fixtures__/xlsx.fixture';
import { DocxExtractor } from './docx.extractor';
import { assertOfficeArchiveSize } from './office-archive.util';
import { OFFICE_PACKAGE_MAX_TOTAL_BYTES } from './office-package.util';
import { XlsxExtractor } from './xlsx.extractor';

jest.setTimeout(120_000);

const REFUSED = /expands to an implausible size/;

/** A valid office file with one more part, whose bytes compress to almost nothing. */
async function withExpandingPart(office: Buffer, size: number): Promise<Buffer> {
	const archive = await JSZip.loadAsync(office);
	archive.file('docProps/padding.xml', Buffer.alloc(size, 0x20));

	return await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

describe('assertOfficeArchiveSize', () => {
	it.each([
		['docx', new DocxExtractor(), async () => createDocxFixture()],
		['xlsx', new XlsxExtractor(), async () => await createMultiSheetXlsx()]
	])('refuses a small %s that expands past the limit, for good', async (_type, extractor, fixture) => {
		const file = await withExpandingPart(await fixture(), OFFICE_PACKAGE_MAX_TOTAL_BYTES + 1024 * 1024);

		expect(file.length).toBeLessThan(1024 * 1024);

		const extraction = extractor.extract(file, { filename: 'file', mimeType: 'office', maxChars: 1000 });

		await expect(extraction).rejects.toThrow(REFUSED);
		await expect(extraction).rejects.toBeInstanceOf(DocsPermanentError);
	});

	it('counts the parts together, not each on its own', async () => {
		const half = Math.ceil(OFFICE_PACKAGE_MAX_TOTAL_BYTES / 2) + 1024 * 1024;
		const archive = new JSZip();
		archive.file('one.xml', Buffer.alloc(half, 0x20));
		archive.file('two.xml', Buffer.alloc(half, 0x20));
		const file = await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });

		await expect(assertOfficeArchiveSize(file)).rejects.toThrow(REFUSED);
	});

	it('CONTROL: still extracts a file with a large part under the limit', async () => {
		const file = await withExpandingPart(createDocxFixture(), 20 * 1024 * 1024);
		const context = { filename: 'handbook.docx', mimeType: 'office', maxChars: 500_000 };
		const plain = await new DocxExtractor().extract(createDocxFixture(), context);

		expect((await new DocxExtractor().extract(file, context)).markdown).toBe(plain.markdown);
	});
});
