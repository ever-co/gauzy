/** Streamdown is ESM only: the stub draws the elements an answer can hold, with the components it was given. */
const mockStreamdown = () => {
	const { createElement } = jest.requireActual('react');
	return {
		Streamdown: ({ components, children }: { components: Record<string, unknown>; children: string }) => {
			const element = JSON.parse(children) as { tag: string; props: Record<string, unknown> };
			return createElement(components[element.tag] ?? element.tag, element.props);
		}
	};
};
// Virtual: the package has no entry point a `require` may resolve.
jest.mock('streamdown', () => mockStreamdown(), { virtual: true });

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MarkdownContent } from './MarkdownContent';

describe('MarkdownContent media', () => {
	let host: HTMLElement;
	let root: Root;

	const show = (tag: string, props: Record<string, unknown>): void => {
		const content = JSON.stringify({ tag, props });
		act(() => root.render(createElement(MarkdownContent, { content })));
	};

	beforeEach(() => {
		(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		host = document.createElement('div');
		root = createRoot(host);
	});

	afterEach(() => act(() => root.unmount()));

	it.each([
		'https://images.example.com/p.png?d=text',
		'//images.example.com/p.png',
		'\\\\images.example.com\\p.png',
		'http://localhost.example.com/p.png'
	])('loads nothing from another site by itself: %s', (src) => {
		show('img', { src, alt: 'Chart' });
		expect(host.querySelector('img')).toBeNull();
		expect(host.querySelector('button')?.textContent).toMatch(/^Show image from .*example\.com: Chart$/);
	});

	it('offers the image in the text size of the answer', () => {
		show('img', { src: 'https://images.example.com/p.png', alt: 'Chart' });
		expect(host.querySelector('button')?.style.fontSize).toBe('inherit');
	});

	it('shows an image from another site once the user asks for it', () => {
		const src = 'https://images.example.com/p.png';
		show('img', { src, alt: 'Chart' });
		act(() => host.querySelector('button')?.click());
		expect(host.querySelector('img')?.getAttribute('src')).toBe(src);
	});

	it.each(['/assets/logo.png', 'data:image/png;base64,AAAA'])('still shows %s at once', (src) => {
		show('img', { src, alt: 'Logo' });
		expect(host.querySelector('img')?.getAttribute('src')).toBe(src);
	});

	it('shows the description while the image is still streaming in', () => {
		show('img', { src: 'streamdown:incomplete-image', alt: 'Chart' });
		expect(host.querySelector('img')).toBeNull();
		expect(host.textContent).toBe('Chart');
	});

	it('draws no <source>, which would load its own address', () => {
		show('source', { srcSet: 'https://images.example.com/p.png' });
		expect(host.querySelector('source')).toBeNull();
	});
});
