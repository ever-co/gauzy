jest.mock('./document-ocr.service', () => ({ DocumentOcrService: class {} }));

import { PDFParse } from 'pdf-parse';
import { DocsPermanentError } from '../errors';
import {
	createNestedGraphicsPdf,
	createPackedPagePdf,
	createRepeatedPagePdf,
	createTextLayerPdf
} from './__fixtures__';
import { capMarkdown } from './extractor.interface';
import { PDF_PARTLY_READ_WARNING, PDF_TIMED_OUT_MESSAGE, PdfExtractor } from './pdf.extractor';
import * as reader from './pdf-text.reader';

jest.setTimeout(300_000);
jest.mock('./pdf-text.reader', () => ({ ...jest.requireActual('./pdf-text.reader') }));

describe('PdfExtractor: the limits on what is read', () => {
	const REPORT = createTextLayerPdf(
		Array.from({ length: 40 }, (_, index) => [`Page number ${index + 1} `.repeat(4), 'x'.repeat(70)])
	);

	const extract = async (maxChars?: number, file = REPORT) =>
		await new PdfExtractor().extract(file, { filename: 'report.pdf', mimeType: 'application/pdf', maxChars });

	afterEach(() => jest.restoreAllMocks());

	it('reads no page after the text that is kept', async () => {
		const read = jest.spyOn(PDFParse.prototype as any, 'getPageText');

		const { metadata } = await extract(1_000, createRepeatedPagePdf(300, 'x'.repeat(100)));

		expect(read.mock.calls.length).toBeLessThan(20);
		expect(metadata.pageCount).toBe(300);
		expect(metadata.truncated).toBe(true);
	});

	it('gives the process its turns while it reads a page that shows one line many times', async () => {
		let turns = 0;
		const timer = setInterval(() => turns++, 10);

		await extract(undefined, createNestedGraphicsPdf(6)).finally(() => clearInterval(timer));

		expect(turns).toBeGreaterThan(5);
	});

	it('gives the process its turns while it reads a page that unpacks to a thousand times its size', async () => {
		const line = 'x'.repeat(70);
		let turns = 0;
		const timer = setInterval(() => turns++, 10);

		const { markdown } = await extract(undefined, createPackedPagePdf(8, line)).finally(() => clearInterval(timer));

		expect(markdown).toBe(`## Page 1\n\n${line}\n\n## Page 2\n\n${line}`);
		expect(turns).toBeGreaterThan(20);
	});

	it.each([[900], [2_500], [5_000_000]])('CONTROL: keeps the same %d characters', async (maxChars) => {
		const whole = await extract();

		const { markdown, metadata } = await extract(maxChars);

		expect(markdown === capMarkdown(whole.markdown, maxChars).markdown).toBe(true);
		expect(metadata.pageCount).toBe(40);
		expect(metadata.truncated).toBe(maxChars < whole.markdown.length);
	});

	it('keeps the pages read before the time ran out, and says so', async () => {
		jest.spyOn(reader, 'readPdfPages').mockResolvedValue({
			pages: ['x'.repeat(80)],
			pageCount: 9,
			isTimedOut: true
		});

		const { markdown, metadata } = await extract();

		expect(markdown).toBe(`## Page 1\n\n${'x'.repeat(80)}`);
		expect(metadata).toMatchObject({ pageCount: 9, truncated: true, warnings: [PDF_PARTLY_READ_WARNING] });
	});

	it('refuses a PDF that gave no usable text in time, for good', async () => {
		jest.spyOn(reader, 'readPdfPages').mockResolvedValue({ pages: [''], pageCount: 9, isTimedOut: true });

		await expect(extract()).rejects.toThrow(new DocsPermanentError(PDF_TIMED_OUT_MESSAGE));
	});
});
