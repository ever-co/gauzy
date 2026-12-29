import { toInertHtml } from './inert-html';

/** `html` as it ends up on the page, once `[innerHTML]` has parsed it again. */
function render(html: string): HTMLElement {
	const host = document.createElement('div');
	host.innerHTML = toInertHtml(html);
	return host;
}

describe('toInertHtml', () => {
	it('keeps the look of a rendered email: styles, tables, pictures and links', () => {
		const email = `<!doctype html><html><head><title>Invoice</title>
			<link href="https://fonts.test/css?family=Ubuntu" rel="stylesheet" type="text/css">
			<style type="text/css">.box > p { color: #336; }</style></head>
			<body style="background:#fff"><table align="center" bgcolor="#eeeeee" cellpadding="0" style="width:600px">
			<tbody><tr><td class="box" style="padding:10px;font-family:Ubuntu"><p>Hello &lt;Marie&gt;</p>
			<img alt="logo" src="https://files.test/logo.png" width="40"><img src="data:image/png;base64,AAAA">
			<a href="https://app.gauzy.test/#/invoice" target="_blank">Open</a><a href="mailto:billing@example.com">Write</a>
			</td></tr></tbody></table></body></html>`;

		const host = render(email);

		expect(host.querySelector('title')?.textContent).toBe('Invoice');
		expect(host.querySelector('link')?.getAttribute('href')).toBe('https://fonts.test/css?family=Ubuntu');
		expect(host.querySelector('style')?.textContent).toBe('.box > p { color: #336; }');
		const table = host.querySelector('table');
		expect(table?.getAttribute('style')).toBe('width:600px');
		expect(table?.getAttribute('bgcolor')).toBe('#eeeeee');
		expect(table?.getAttribute('align')).toBe('center');
		expect(host.querySelector('td.box p')?.textContent).toBe('Hello <Marie>');
		const pictures = Array.from(host.querySelectorAll('img')).map((img) => img.getAttribute('src'));
		expect(pictures).toEqual(['https://files.test/logo.png', 'data:image/png;base64,AAAA']);
		const links = Array.from(host.querySelectorAll('a')).map((a) => a.getAttribute('href'));
		expect(links).toEqual(['https://app.gauzy.test/#/invoice', 'mailto:billing@example.com']);
	});

	it('leaves out event handlers and keeps the element', () => {
		const host = render('<img src="https://files.test/a.png" onerror="run()"><p ONCLICK="run()" class="a">text</p>');

		expect(host.querySelector('img')?.getAttributeNames()).toEqual(['src']);
		expect(host.querySelector('p')?.getAttributeNames()).toEqual(['class']);
	});

	it.each([
		['script', '<script>run()</script>'],
		['iframe', '<iframe srcdoc="<script>run()</script>"></iframe>'],
		['object', '<object data="https://files.test/a.swf"></object>'],
		['embed', '<embed src="https://files.test/a.swf">'],
		['svg', '<svg><a xlink:href="javascript:run()"><text>x</text></a></svg>'],
		['math', '<math><mtext><style><img src=x onerror=run()></style></mtext></math>'],
		['template', '<template><img src=x onerror=run()></template>'],
		['noscript', '<noscript><img src=x onerror=run()></noscript>'],
		['base', '<base href="https://other.test/">'],
		['meta', '<meta http-equiv="refresh" content="0;url=https://other.test/">'],
		['form', '<form action="https://other.test/"><input name="password"></form>']
	])('leaves out %s, and keeps what stands around it', (tag, html) => {
		const host = render(`<p>before</p>${html}<p>after</p>`);

		expect(host.querySelector(tag)).toBeNull();
		expect(host.querySelector('[onerror], [action], input')).toBeNull();
		expect(host.textContent).toBe('beforeafter');
	});

	it('keeps the text of an element it leaves out when that text is for the reader', () => {
		expect(toInertHtml('<form><p>Total: 40</p></form><x-note>Paid</x-note>')).toBe('<p>Total: 40</p>Paid');
	});

	it.each([['javascript:run()'], [' JavaScript:run()'], ['java\nscript:run()'], ['data:text/html,x'], ['vbscript:run()']])(
		'removes the target of a link to %p',
		(href) => {
			const host = render(`<a href="${href}">open</a><button formaction="${href}">send</button>`);

			expect(host.querySelector('a')?.hasAttribute('href')).toBe(false);
			expect(host.querySelector('button')?.hasAttribute('formaction')).toBe(false);
			expect(host.textContent).toBe('opensend');
		}
	);

	it('leaves out a link element that is not a stylesheet', () => {
		expect(toInertHtml('<link rel="import" href="https://other.test/a.html">')).toBe('');
		expect(toInertHtml('<link rel="stylesheet" href="data:text/css,p{}">')).toBe('');
	});

	it('reads the same after a second pass', () => {
		const once = toInertHtml('<style>a::after { content: "<b>"; }</style><p title="a > b">1 &amp; 2</p>');

		expect(toInertHtml(once)).toBe(once);
	});

	it.each([[null], [undefined], ['']])('gives an empty string for %p', (html) => {
		expect(toInertHtml(html)).toBe('');
	});
});
