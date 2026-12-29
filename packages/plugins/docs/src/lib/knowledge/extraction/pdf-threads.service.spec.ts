jest.mock('./document-ocr.service', () => ({ DocumentOcrService: class {} }));

import { Logger } from '@nestjs/common';
import { dirname, join } from 'path';
import { Worker } from 'worker_threads';
import { DocsPermanentError, DocsTransientError } from '../errors';
import {
	createCorruptPdf,
	createEncryptedPdf,
	createImagePdf,
	createNestedGraphicsPdf,
	createPackedPagePdf,
	createRepeatedPagePdf,
	createScannedPdf,
	createTextLayerPdf
} from './__fixtures__';
import { PdfExtractor } from './pdf.extractor';
import { PdfRasterizerService } from './pdf-rasterizer.service';
import { IPdfReadLimits, readPdfPages } from './pdf-text.reader';
import { IPdfjsCopy, PDF_THREAD_LIMIT, PDF_THREAD_MEMORY_LIMIT, PdfThreadsService } from './pdf-threads.service';

// The real pdf.js, in real threads: starting one takes seconds on a busy machine.
jest.setTimeout(300_000);

const LINE = 'one line of text, long enough to be taken for a page that is not a scan';
const FILE = { filename: 'a.pdf', mimeType: 'application/pdf' };
const PDFJS: IPdfjsCopy = {
	PDFWorker: { create: () => ({ destroy: () => undefined }) },
	parserPath: join(dirname(require.resolve('pdf-parse')), 'pdf.worker.mjs')
};

describe('PdfThreadsService', () => {
	let threads: PdfThreadsService;

	const read = async (file: Buffer, limits: IPdfReadLimits = {}, service?: PdfThreadsService) =>
		await readPdfPages(new Uint8Array(file), limits, service);

	/** What a read gives, or the error it ends with. */
	const outcome = async (reading: Promise<unknown>) =>
		await reading.catch((error: Error) => ({ name: error.name, message: error.message }));

	const running = () => threads['threads'].size;

	/** Whether a thread has started and pdf.js is at work in it. */
	const isReading = () => [...threads['threads']].some((thread) => thread.worker);

	const until = async (isReached: () => boolean) => {
		while (!isReached()) {
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
	};

	/** Makes every thread fail at its start, as in a build that keeps the parser out of its reach. */
	const breakThreads = () => {
		const open = threads.open.bind(threads);
		return jest
			.spyOn(threads, 'open')
			.mockImplementation((locate) => open(() => ({ ...locate(), parserPath: join(__dirname, 'missing.mjs') })));
	};

	beforeEach(() => {
		threads = new PdfThreadsService();
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		threads.onApplicationShutdown(undefined, 0);
		await until(() => running() === 0);
	});

	it('ends a thread that is busy with one page when the time is up, and keeps the pages before it', async () => {
		const file = createPackedPagePdf(64, LINE);

		const { pages, isTimedOut } = await read(file, { timeLimitMs: 3_000 }, threads);

		expect(pages.map((page) => page.trim())).toEqual([LINE, '']);
		expect(isTimedOut).toBe(true);
		await until(() => running() === 0);
	});

	it.each<[string, Buffer, IPdfReadLimits]>([
		['a text layer', createTextLayerPdf([[LINE, 'and a second one'], ['page two'], []]), {}],
		['a scan', createScannedPdf(), {}],
		['a page with an image', createImagePdf(), {}],
		['one page many times', createRepeatedPagePdf(40, LINE), {}],
		['one page many times, cut off', createRepeatedPagePdf(40, LINE), { maxChars: 500 }],
		['nested graphics', createNestedGraphicsPdf(4), {}],
		['nested graphics, cut off', createNestedGraphicsPdf(12), { maxChars: 5_000 }],
		['a packed page', createPackedPagePdf(1, LINE), {}],
		['a file with a password', createEncryptedPdf(), {}],
		['a corrupt file', createCorruptPdf(), {}]
	])('reads the same with and without a thread: %s', async (_name, file, limits) => {
		const open = jest.spyOn(threads, 'open');

		const withThread = await outcome(read(file, limits, threads));

		expect(await open.mock.results[0].value).not.toBeNull();
		expect(withThread).toEqual(await outcome(read(file, limits)));
	});

	it('draws the same with and without a thread', async () => {
		const withoutThreads = new PdfThreadsService();
		jest.spyOn(withoutThreads, 'open').mockResolvedValue(null);
		const file = createImagePdf();

		const drawn = await new PdfRasterizerService(threads).renderPages(file, 1);

		expect(drawn).toEqual(await new PdfRasterizerService(withoutThreads).renderPages(file, 1));
	});

	it('reads without a thread where none can start, and warns once', async () => {
		const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const open = breakThreads();

		const first = await read(createTextLayerPdf([[LINE]]), {}, threads);
		await read(createTextLayerPdf([[LINE]]), {}, threads);

		expect(first.pages.map((page) => page.trim())).toEqual([LINE]);
		expect(await open.mock.results[0].value).toBeNull();
		expect(warn).toHaveBeenCalledTimes(1);
		expect(threads['turnsTaken']).toBe(0);
	});

	it('lets a PDF wait when as many threads as allowed are running', async () => {
		const open = await Promise.all(Array.from({ length: PDF_THREAD_LIMIT }, () => threads.open(() => PDFJS)));
		const next = threads.open(() => PDFJS);
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(running()).toBe(PDF_THREAD_LIMIT);

		open[0]?.close();

		expect(await next).not.toBeNull();
		expect(running()).toBe(PDF_THREAD_LIMIT);
	});

	it('lets a PDF that is being read at shutdown finish', async () => {
		const reading = read(createPackedPagePdf(1, LINE), {}, threads);
		await until(isReading);

		threads.onApplicationShutdown();

		expect((await reading).pages.map((page) => page.trim())).toEqual([LINE, LINE]);
	});

	it('ends the threads that are left after a shutdown, so that the job is tried again', async () => {
		const extractor = new PdfExtractor(undefined, threads);
		const extract = async () => await extractor.extract(createPackedPagePdf(64, LINE), FILE);
		const reading = outcome(extract());
		await until(isReading);

		threads.onApplicationShutdown(undefined, 0);

		expect(await reading).toMatchObject({ name: DocsTransientError.name });
		await expect(extract()).rejects.toThrow(DocsTransientError);
		await until(() => running() === 0);
	});

	it.each([
		['text', (file: Buffer) => new PdfExtractor(undefined, threads).extract(file, FILE)],
		['drawing', (file: Buffer) => new PdfRasterizerService(threads).renderPages(file, 2)]
	])('refuses a file for good that unpacks to more than a thread may hold: %s', async (_name, use) => {
		const statistics = { external_memory: PDF_THREAD_MEMORY_LIMIT + 1 } as Awaited<
			ReturnType<Worker['getHeapStatistics']>
		>;
		const file = createPackedPagePdf(64, LINE);
		const using = outcome(use(file));
		await until(isReading);
		await new Promise((resolve) => setTimeout(resolve, 1_000));
		expect(running()).toBe(1);

		jest.spyOn(Worker.prototype, 'getHeapStatistics').mockResolvedValue(statistics);

		expect(await using).toEqual({
			name: DocsPermanentError.name,
			message: 'This PDF needs too much memory to read.'
		});
	});

	it('refuses the file for good when it brought its thread down', async () => {
		const extractor = new PdfExtractor(undefined, threads);
		const reading = outcome(extractor.extract(createPackedPagePdf(64, LINE), FILE));
		await until(isReading);

		await Promise.all([...threads['threads']].map((thread) => thread['thread'].terminate()));

		expect(await reading).toMatchObject({ name: DocsPermanentError.name });
	});
});
