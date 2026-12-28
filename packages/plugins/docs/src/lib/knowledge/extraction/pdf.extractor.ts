import { Injectable, Optional } from '@nestjs/common';
import { DocsPermanentError, DocsTransientError, isTransientError } from '../errors';
import { DocumentOcrService } from './document-ocr.service';
import {
	capMarkdown,
	countWords,
	IDocumentExtractionContext,
	IDocumentExtractionResult,
	IDocumentExtractor,
	normalizeMarkdown
} from './extractor.interface';
import { IPdfPageTexts, readPdfPages } from './pdf-text.reader';
import { PdfThreadsService } from './pdf-threads.service';

/** Below this average of meaningful chars per page the PDF is considered scanned. */
export const PDF_SCANNED_CHARS_PER_PAGE = 50;

/**
 * The message a scanned PDF fails with when OCR cannot run.
 *
 * 🛑 **Unchanged on purpose.** It is what this extractor threw before OCR existed, and it is
 * what it still throws whenever OCR is off, no vision model resolves, or no PDF renderer is
 * installed — so a deployment that enables nothing sees byte-identical behavior, down to the
 * `statusMessage` on the row.
 */
export const PDF_OCR_UNAVAILABLE_MESSAGE =
	'This PDF appears to be scanned (no usable text layer). OCR is not available yet.';

/** What a PDF fails with when the time ran out before it gave usable text. */
export const PDF_TIMED_OUT_MESSAGE = 'This PDF takes too long to read.';

/** What is noted on a PDF whose first pages were read before the time ran out. */
export const PDF_PARTLY_READ_WARNING = 'Reading this PDF took too long: the text stops at the last page that was read.';

/**
 * PDF extractor (text layer): per-page extraction in reading order via `pdf-parse`,
 * with a `## Page N` locator heading per page when `pageCount > 1`. Pipe tables are not
 * reconstructed (raw text).
 *
 * Scanned PDFs (average < 50 meaningful chars/page) — and any run carrying `forceOcr` —
 * route to provider-vision OCR, which is env-gated (`GAUZY_DOCS_OCR_ENABLED`) and returns
 * `null` whenever it cannot run; that `null` reproduces the pre-OCR permanent error exactly.
 * Corrupt or password-protected files are a permanent error.
 */
@Injectable()
export class PdfExtractor implements IDocumentExtractor {
	// `@Optional()` so the extractor is still constructible on its own — the extraction specs
	// build the providers directly, and a `new PdfExtractor()` must keep the pre-OCR behavior.
	constructor(
		@Optional() private readonly ocrService?: DocumentOcrService,
		@Optional() private readonly threads: PdfThreadsService = new PdfThreadsService()
	) {}

	/**
	 * @inheritdoc
	 */
	supports(mime: string): boolean {
		return mime === 'application/pdf';
	}

	/**
	 * @inheritdoc
	 */
	async extract(buffer: Buffer, ctx: IDocumentExtractionContext): Promise<IDocumentExtractionResult> {
		// `forceOcr` (the reprocess dialog's "run OCR" option) bypasses the text-layer fast
		// path entirely — a PDF whose text layer is present but garbage is exactly the case
		// a human reaches for it.
		if (ctx.forceOcr) {
			return this.extractViaOcr(buffer, ctx);
		}

		let text: IPdfPageTexts;
		try {
			// A standalone `Uint8Array` (`byteOffset: 0`), not the Buffer itself: pdf.js resolves every xref
			// offset against `bytes.buffer`, and a small Node `Buffer` is a view into the shared 8 KiB allocation
			// pool, so a parse of the pooled view read from the pool base and died with "bad XRef entry" —
			// non-deterministically, depending on the pool's fill level (seen with pdf-parse 1's loopback worker).
			const bytes = new Uint8Array(buffer);
			text = await readPdfPages(bytes, { maxChars: ctx.maxChars }, this.threads);
		} catch (error) {
			if (isTransientError(error)) {
				throw new DocsTransientError('Temporary failure while reading the PDF.', error);
			}
			if (error instanceof DocsPermanentError) {
				throw error;
			}
			throw new DocsPermanentError(
				'The PDF could not be read — it may be corrupt or password-protected.',
				error
			);
		}

		const { pages, pageCount, isTimedOut } = text;

		// Scanned heuristic: average < 50 meaningful chars/page ⇒ OCR path (P1, M5).
		const meaningfulChars = pages.reduce((sum, page) => sum + page.replace(/\s+/g, '').length, 0);
		const average = pages.length > 0 ? meaningfulChars / pages.length : 0;
		if (average < PDF_SCANNED_CHARS_PER_PAGE) {
			if (isTimedOut) {
				throw new DocsPermanentError(PDF_TIMED_OUT_MESSAGE);
			}
			return this.extractViaOcr(buffer, ctx);
		}

		const rendered =
			pageCount > 1
				? pages.map((page, index) => `## Page ${index + 1}\n\n${page.trim()}`).join('\n\n')
				: (pages[0] ?? '').trim();

		const normalized = normalizeMarkdown(rendered);
		const { markdown, truncated } = capMarkdown(normalized, ctx.maxChars);

		return {
			markdown,
			metadata: {
				pageCount,
				truncated: truncated || isTimedOut,
				warnings: isTimedOut ? [PDF_PARTLY_READ_WARNING] : undefined,
				wordCount: countWords(markdown)
			}
		};
	}

	/**
	 * The OCR branch: render the leading pages and transcribe them through the AI provider
	 * seam. `null` — OCR disabled, no vision model, or no PDF renderer in this process —
	 * reproduces the pre-OCR permanent error verbatim, so nothing regresses.
	 */
	private async extractViaOcr(
		buffer: Buffer,
		ctx: IDocumentExtractionContext
	): Promise<IDocumentExtractionResult> {
		const ocr = this.ocrService ? await this.ocrService.transcribePdf(buffer, ctx) : null;
		if (!ocr) {
			throw new DocsPermanentError(PDF_OCR_UNAVAILABLE_MESSAGE);
		}

		const normalized = normalizeMarkdown(ocr.markdown);
		const { markdown, truncated } = capMarkdown(normalized, ctx.maxChars);

		return {
			markdown,
			metadata: {
				pageCount: ocr.provenance.pageCount,
				truncated: truncated || ocr.provenance.capped,
				warnings: ocr.warnings.length ? ocr.warnings : undefined,
				wordCount: countWords(markdown),
				ocr: ocr.provenance
			}
		};
	}
}
