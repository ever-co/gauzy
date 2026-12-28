import { Injectable } from '@nestjs/common';
import * as mammoth from 'mammoth';
import { DEFAULT_DOCS_MAX_EXTRACTED_CHARS } from '../../docs.constants';
import { DocsPermanentError } from '../errors';
import {
	capMarkdown,
	countWords,
	IDocumentExtractionContext,
	IDocumentExtractionResult,
	IDocumentExtractor,
	normalizeMarkdown
} from './extractor.interface';
import { createTurndown } from './html.extractor';
import { assertOfficeArchiveSize } from './office-archive.util';

/** The ZIP local-file-header signature — a legacy binary `.doc` never starts with it. */
const ZIP_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

/**
 * DOCX extractor: docx → semantic HTML (mammoth) → markdown (turndown + GFM, pipe tables
 * preserved). Legacy binary `.doc` is a permanent error with an actionable message.
 */
@Injectable()
export class DocxExtractor implements IDocumentExtractor {
	/**
	 * @inheritdoc
	 */
	supports(mime: string): boolean {
		return mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
	}

	/**
	 * @inheritdoc
	 */
	async extract(buffer: Buffer, ctx: IDocumentExtractionContext): Promise<IDocumentExtractionResult> {
		if (buffer.length < 4 || !buffer.subarray(0, 4).equals(ZIP_SIGNATURE)) {
			throw new DocsPermanentError('Legacy .doc is not supported — save as .docx and re-upload.');
		}

		let html: string;
		let warnings: string[] | undefined;
		try {
			await assertOfficeArchiveSize(buffer);
			const result = await mammoth.convertToHtml({ buffer }, { convertImage: this.boundedPictures(buffer, ctx) });
			html = result.value ?? '';
			const messages = (result.messages ?? [])
				.filter((message: any) => message?.type === 'warning')
				.map((message: any) => String(message.message).slice(0, 200))
				.slice(0, 10);
			warnings = messages.length > 0 ? messages : undefined;
		} catch (error) {
			if (error instanceof DocsPermanentError) {
				throw error;
			}
			throw new DocsPermanentError('The document could not be read — it may be corrupt or password-protected.', error);
		}

		const converted = createTurndown().turndown(html);
		const normalized = normalizeMarkdown(converted);
		const { markdown, truncated } = capMarkdown(normalized, ctx.maxChars);

		return {
			markdown,
			metadata: { truncated, warnings, wordCount: countWords(markdown) }
		};
	}

	/**
	 * Embeds the pictures as `mammoth` does by default, until they outgrow the file and the text that is kept.
	 *
	 * A document can show one stored picture any number of times, and each showing embeds the whole picture again.
	 * Pictures are converted one after the other in reading order, so the ones left empty come after more text than
	 * `maxChars` keeps. Twice the size of the file is room for every stored picture once, encoded.
	 *
	 * @param buffer The uploaded file bytes.
	 * @param ctx The extraction context.
	 */
	private boundedPictures(buffer: Buffer, ctx: IDocumentExtractionContext) {
		const keptChars = ctx.maxChars || DEFAULT_DOCS_MAX_EXTRACTED_CHARS;
		const limit = 2 * buffer.length + keptChars;
		let embedded = 0;

		return mammoth.images.imgElement(async (image) => {
			if (embedded > limit) {
				return { src: '' };
			}

			const encoded = await image.readAsBase64String();
			embedded += encoded.length;
			return { src: `data:${image.contentType};base64,${encoded}` };
		});
	}
}
