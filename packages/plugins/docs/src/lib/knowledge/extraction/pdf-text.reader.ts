import { PDFParse } from 'pdf-parse';
import { normalizeMarkdown } from './extractor.interface';

/** How long one PDF may be read. A file of several thousand pages takes well under a minute. */
export const PDF_READ_TIME_LIMIT_MS = 5 * 60_000;

/** The text pdf.js reads from one page. */
interface IPageText {
	items: { str?: string }[];
	styles: Record<string, unknown>;
	lang: string | null;
}

interface IPdfPage {
	getTextContent(params: unknown): Promise<IPageText>;
	streamTextContent(params: unknown): ReadableStream<IPageText>;
}

/** The part of pdf-parse that opens the file. It has no public way to the pages it reads. */
interface IPdfDocumentLoader {
	load(): Promise<{ numPages: number; getPage(pageNumber: number): Promise<IPdfPage> }>;
}

export interface IPdfReadLimits {
	/** How much text is kept: the pages after it are not read. */
	maxChars?: number;
	timeLimitMs?: number;
}

export interface IPdfPageTexts {
	/** The text of the pages that were read, from the first one on. */
	pages: string[];
	/** How many pages the file has. */
	pageCount: number;
	/** Whether the time ran out before the text was complete. */
	isTimedOut: boolean;
}

/**
 * Reads the text layer of a PDF page by page.
 *
 * A small file can list one page thousands of times, and the graphics of a page can contain themselves many times
 * over. pdf.js reads both to the end without giving the process a turn in between, so the text is taken in small
 * pieces here, and reading stops when more text was read than is kept or when the time is up.
 *
 * @param bytes The file.
 * @param limits What is kept and how long it may take.
 */
export async function readPdfPages(bytes: Uint8Array, limits: IPdfReadLimits): Promise<IPdfPageTexts> {
	const maxChars = limits.maxChars || Number.POSITIVE_INFINITY;
	const deadline = Date.now() + (limits.timeLimitMs ?? PDF_READ_TIME_LIMIT_MS);
	const isTimeUp = () => Date.now() > deadline;

	const pages: string[] = [];
	let chars = 0;
	let leavePage: () => void = () => undefined;

	// pdf-parse 2 answers the text page by page, so `## Page N` locators can be emitted. Its options
	// reproduce what this extractor's own page renderer did on pdf-parse 1: a new line whenever an item
	// sits on another baseline (`lineThreshold: 0`), items on one baseline joined with nothing (no cell
	// separator), and no page marker of the library's own.
	const parser = new PDFParse({ data: bytes });
	try {
		const document = await (parser as unknown as IPdfDocumentLoader).load();
		const pageCount = document.numPages;

		for (let pageNumber = 1; pageNumber <= pageCount && chars <= maxChars && !isTimeUp(); pageNumber++) {
			leavePage = readInTurns(await document.getPage(pageNumber), maxChars - chars, isTimeUp);

			const result = await parser.getText({
				partial: [pageNumber],
				lineEnforce: true,
				lineThreshold: 0,
				cellSeparator: '',
				pageJoiner: ''
			});
			const text = result.pages[0]?.text ?? '';
			pages.push(text);
			chars += normalizeMarkdown(text).length;
			await nextTurn();
		}

		return { pages, pageCount, isTimedOut: chars <= maxChars && isTimeUp() };
	} finally {
		const closed = parser.destroy();
		// In this order: pdf.js closes when the page that was left half-way ends, and it would read that page to its
		// end if it were let go before.
		leavePage();
		await closed;
	}
}

/**
 * Makes a page hand over its text in pieces, with a turn for the rest of the process after each.
 *
 * @returns What lets go of the page.
 */
function readInTurns(page: IPdfPage, maxChars: number, isTimeUp: () => boolean): () => void {
	let reader: ReadableStreamDefaultReader<IPageText> | undefined;

	page.getTextContent = async (params) => {
		reader = page.streamTextContent(params).getReader();
		const text: IPageText = { items: [], styles: {}, lang: null };
		let chars = 0;

		while (chars <= maxChars && !isTimeUp()) {
			const { value, done } = await reader.read();
			if (done) {
				break;
			}
			for (const item of value.items) {
				text.items.push(item);
				chars += item.str?.trim().length ?? 0;
			}
			Object.assign(text.styles, value.styles);
			text.lang ??= value.lang;
			await nextTurn();
		}
		return text;
	};

	return () => {
		// pdf.js only lets go for a reason that is an `Error`.
		reader?.cancel(new Error('The rest of the page is not needed.')).catch(() => undefined);
	};
}

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
