import { toHttpUrl } from './safe-url';

/** Elements that draw text, tables and pictures. Anything else is left out. */
const DRAWN_ELEMENTS = new Set(
	(
		'a abbr address area article aside b bdi bdo big blockquote br button caption center cite code col colgroup dd del ' +
		'details dfn dir div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd label li link ' +
		'main map mark menu nav ol p picture pre q rp rt ruby s samp section small source span strike strong style sub ' +
		'summary sup table tbody td tfoot th thead time title tr tt u ul var wbr'
	).split(' ')
);

/** Elements left out together with their content, which is code or another page and never text to read. */
const DROPPED_WITH_CONTENT = new Set(
	'applet embed frame frameset iframe math noembed noframes noscript object plaintext script svg template xmp'.split(' ')
);

/** Attributes that send the reader or a form somewhere, or hold a page of their own. */
const DROPPED_ATTRIBUTES = new Set(['action', 'formaction', 'ping', 'srcdoc', 'xlink:href']);

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';

/**
 * A stored or rendered HTML document (an email, an invoice template) as markup that looks the same and runs nothing.
 *
 * Angular's own sanitizer drops `<style>` and `style`, which is the whole look of an email. This keeps both, and leaves
 * out scripts, event handlers, embedded pages, forms, SVG and MathML, and links that are not http(s), mail or phone.
 * The input is parsed with DOMParser, which runs no script and loads nothing.
 */
export function toInertHtml(html: string | null | undefined): string {
	if (!html) {
		return '';
	}
	const { head, body } = new DOMParser().parseFromString(html, 'text/html');
	const elements = [...Array.from(head.querySelectorAll('*')), ...Array.from(body.querySelectorAll('*'))];
	for (const element of elements) {
		makeInert(element);
	}
	return head.innerHTML + body.innerHTML;
}

function makeInert(element: Element): void {
	const isHtml = element.namespaceURI === HTML_NAMESPACE;
	if (!isHtml || DROPPED_WITH_CONTENT.has(element.localName)) {
		element.remove();
		return;
	}
	if (!DRAWN_ELEMENTS.has(element.localName)) {
		element.replaceWith(...Array.from(element.childNodes));
		return;
	}
	if (element.localName === 'link' && !isStylesheetLink(element)) {
		element.remove();
		return;
	}
	for (const { name, value } of Array.from(element.attributes)) {
		if (!isInertAttribute(name, value)) {
			element.removeAttribute(name);
		}
	}
}

function isStylesheetLink(element: Element): boolean {
	const rel = element.getAttribute('rel')?.trim().toLowerCase();
	return rel === 'stylesheet' && !!toHttpUrl(element.getAttribute('href'));
}

function isInertAttribute(name: string, value: string): boolean {
	if (name.startsWith('on') || DROPPED_ATTRIBUTES.has(name)) {
		return false;
	}
	if (name === 'href') {
		return !!toHttpUrl(value) || /^(mailto|tel):/i.test(value.trim());
	}
	if (name === 'src') {
		return !!toHttpUrl(value) || /^(data:image\/|cid:)/i.test(value.trim());
	}
	return true;
}
