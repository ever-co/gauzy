import { TestBed } from '@angular/core/testing';
import { DomSanitizer } from '@angular/platform-browser';
import { SafeHtmlPipe } from './safe-html.pipe';

describe('SafeHtmlPipe', () => {
	let pipe: SafeHtmlPipe;

	beforeEach(() => {
		TestBed.configureTestingModule({
			providers: [{ provide: DomSanitizer, useValue: { bypassSecurityTrustHtml: (html: string) => html } }]
		});
		pipe = TestBed.runInInjectionContext(() => new SafeHtmlPipe());
	});

	it('keeps the styles of a stored email', () => {
		const email = '<style>p{color:red}</style><p style="margin:0">Hi</p>';

		expect(pipe.transform(email)).toBe(email);
	});

	it('leaves out what could run', () => {
		const email = '<p onclick="run()">Hi</p><img src="https://files.test/a.png" onerror="run()"><script>run()</script>';

		expect(pipe.transform(email)).toBe('<p>Hi</p><img src="https://files.test/a.png">');
	});

	it('gives nothing for an email without content', () => {
		expect(pipe.transform('')).toBeUndefined();
	});
});
