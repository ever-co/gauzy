import * as JSZip from 'jszip';
import * as mammoth from 'mammoth';
import { DocxExtractor } from './docx.extractor';
import { capMarkdown, normalizeMarkdown } from './extractor.interface';
import { createTurndown } from './html.extractor';

jest.setTimeout(120_000);

const OFFICE = 'http://schemas.openxmlformats.org';
const PICTURE = Buffer.alloc(30_000, 7);
const ENCODED = PICTURE.toString('base64');

/** A document that shows its one stored picture the given number of times, with a line of text after each. */
async function documentShowing(times: number): Promise<Buffer> {
	const showings = Array.from(
		{ length: times },
		(_, index) =>
			'<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="p1"/>' +
			'</pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>' +
			`<w:p><w:r><w:t>Line ${index + 1}</w:t></w:r></w:p>`
	);
	const archive = new JSZip();
	archive.file(
		'[Content_Types].xml',
		`<Types xmlns="${OFFICE}/package/2006/content-types"><Default Extension="png" ContentType="image/png"/></Types>`
	);
	archive.file(
		'word/_rels/document.xml.rels',
		`<Relationships xmlns="${OFFICE}/package/2006/relationships"><Relationship Id="p1" Type="${OFFICE}/officeDocument/2006/relationships/image" Target="media/one.png"/></Relationships>`
	);
	archive.file('word/media/one.png', PICTURE);
	archive.file(
		'word/document.xml',
		`<w:document xmlns:w="${OFFICE}/wordprocessingml/2006/main" xmlns:r="${OFFICE}/officeDocument/2006/relationships" xmlns:wp="${OFFICE}/drawingml/2006/wordprocessingDrawing" xmlns:a="${OFFICE}/drawingml/2006/main" xmlns:pic="${OFFICE}/drawingml/2006/picture"><w:body>${showings.join('')}</w:body></w:document>`
	);

	return await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

describe('DocxExtractor: a picture shown many times', () => {
	const extract = async (file: Buffer, maxChars: number) =>
		await new DocxExtractor().extract(file, { filename: 'plan.docx', mimeType: 'office', maxChars });

	afterEach(() => jest.restoreAllMocks());

	it('stops embedding the picture once more is embedded than the text that is kept', async () => {
		const convert = jest.spyOn(mammoth, 'convertToHtml');
		const maxChars = 200_000;

		await extract(await documentShowing(60), maxChars);
		const { value: html } = await convert.mock.results[0].value;

		expect(html.length).toBeLessThan(maxChars + 4 * ENCODED.length);
	});

	it('CONTROL: keeps exactly the text it kept before when the document is cut at the limit', async () => {
		const maxChars = 200_000;
		const file = await documentShowing(60);
		const { value: everyPicture } = await mammoth.convertToHtml({ buffer: file });
		const before = capMarkdown(normalizeMarkdown(createTurndown().turndown(everyPicture)), maxChars);

		const { markdown, metadata } = await extract(file, maxChars);

		expect(metadata.truncated).toBe(true);
		expect(markdown).toContain('Line 4');
		expect(markdown === before.markdown).toBe(true);
	});

	it('CONTROL: embeds every showing of a picture that fits', async () => {
		const { markdown } = await extract(await documentShowing(12), 500_000);

		expect(markdown.split(ENCODED)).toHaveLength(13);
		expect(markdown).toContain('Line 12');
	});
});
