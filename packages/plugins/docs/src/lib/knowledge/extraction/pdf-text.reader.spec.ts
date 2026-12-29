import { createNestedGraphicsPdf, createRepeatedPagePdf } from './__fixtures__';
import { IPdfReadLimits, readPdfPages } from './pdf-text.reader';

// The real pdf.js: loading it alone takes seconds on a busy machine.
jest.setTimeout(300_000);

describe('readPdfPages', () => {
	const read = async (file: Buffer, limits: IPdfReadLimits) => await readPdfPages(new Uint8Array(file), limits);

	it('stops at the page that passes the text that is kept', async () => {
		const text = 'x'.repeat(100);

		const { pages, pageCount, isTimedOut } = await read(createRepeatedPagePdf(400, text), { maxChars: 1_000 });

		expect(pageCount).toBe(400);
		expect(pages).toHaveLength(11);
		expect(isTimedOut).toBe(false);
	});

	it('stops inside a page that shows more text than is kept', async () => {
		const { pages, isTimedOut } = await read(createNestedGraphicsPdf(12), { maxChars: 5_000 });

		expect(pages[0].length).toBeGreaterThan(5_000);
		expect(pages[0].length).toBeLessThan(50_000);
		expect(isTimedOut).toBe(false);
	});

	it('stops when the time is up and gives the process its turns meanwhile', async () => {
		let turns = 0;
		const timer = setInterval(() => turns++, 10);

		const { isTimedOut } = await read(createNestedGraphicsPdf(12), { timeLimitMs: 2_000 }).finally(() =>
			clearInterval(timer)
		);

		expect(isTimedOut).toBe(true);
		expect(turns).toBeGreaterThan(5);
	});

	it('CONTROL: reads every page and all of its text when it is kept', async () => {
		const { pages, pageCount, isTimedOut } = await read(createNestedGraphicsPdf(4), { maxChars: 5_000_000 });
		const repeated = await read(createRepeatedPagePdf(30, 'one page'), {});

		expect(pageCount).toBe(1);
		expect(pages[0].match(/hello there/g)).toHaveLength(125);
		expect(isTimedOut).toBe(false);
		expect(repeated.pages.map((text) => text.trim())).toEqual(Array(30).fill('one page'));
	});
});
