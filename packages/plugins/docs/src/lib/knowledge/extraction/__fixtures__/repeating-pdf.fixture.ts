/** PDFs of a few kilobytes that show one page or one line of text many times. */

const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';

const stream = (dictionary: string, body: string) =>
	`<< ${dictionary} /Length ${body.length} >>\nstream\n${body}\nendstream`;

const page = (contents: number, resources: string) =>
	`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contents} 0 R /Resources << ${resources} >> >>`;

const show = (text: string) => `BT /F 12 Tf 10 700 Td (${text}) Tj ET`;

/** A PDF from its numbered objects: 1 is the catalog, 2 the page tree, 3 the first page. */
function pdf(objects: string[]): Buffer {
	let text = '%PDF-1.7\n';
	const offsets = objects.map((object, index) => {
		const offset = text.length;
		text += `${index + 1} 0 obj\n${object}\nendobj\n`;
		return `${String(offset).padStart(10, '0')} 00000 n \n`;
	});
	const start = text.length;
	const size = objects.length + 1;
	text += `xref\n0 ${size}\n0000000000 65535 f \n${offsets.join('')}`;
	text += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
	return Buffer.from(text, 'latin1');
}

/** One page, listed as many times as asked. */
export const createRepeatedPagePdf = (times: number, text: string): Buffer =>
	pdf([
		CATALOG,
		`<< /Type /Pages /Count ${times} /Kids [${'3 0 R '.repeat(times)}] >>`,
		page(4, '/Font << /F 5 0 R >>'),
		stream('', show(text)),
		FONT
	]);

/** One page whose graphics hold the next graphics five times, down to a line of text. */
export function createNestedGraphicsPdf(depth: number): Buffer {
	const levels = Array.from({ length: depth }, (_, level) => {
		const isLast = level === depth - 1;
		const inner = isLast ? '' : `/XObject << /X ${level + 7} 0 R >>`;
		const dictionary = `/Type /XObject /Subtype /Form /BBox [0 0 612 792] /Resources << /Font << /F 5 0 R >> ${inner} >>`;
		return stream(dictionary, isLast ? show('hello there') : '/X Do '.repeat(5));
	});
	return pdf([
		CATALOG,
		'<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
		page(4, '/XObject << /X 6 0 R >>'),
		stream('', '/X Do'),
		FONT,
		...levels
	]);
}
