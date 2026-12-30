import { chatMarkdownCss } from './chat-markdown-css';

describe('the space around an image of an answer', () => {
	let sheet: HTMLStyleElement;
	let answer: HTMLElement;

	const spaceBelow = (selector: string): string => {
		const element = answer.querySelector(selector) as HTMLElement;
		return getComputedStyle(element).marginBottom;
	};

	beforeEach(() => {
		sheet = document.createElement('style');
		sheet.textContent = chatMarkdownCss;
		document.head.append(sheet);

		// The renderer takes the paragraph away from an image that stands alone, and keeps it around one in a sentence.
		answer = document.createElement('div');
		answer.className = 'gz-ai-chat-markdown';
		answer.innerHTML = `<div>
			<p class="text">Here is the chart:</p>
			<button class="alone">Show image</button>
			<img class="shown" />
			<p class="sentence">See <button class="inline">Show image</button> first.</p>
		</div>`;
		document.body.append(answer);
	});

	afterEach(() => {
		sheet.remove();
		answer.remove();
	});

	it('keeps the text below an image as far away as below a paragraph, before and after it is shown', () => {
		expect(spaceBelow('.text')).toBeTruthy();
		expect(spaceBelow('.alone')).toBe(spaceBelow('.text'));
		expect(spaceBelow('.shown')).toBe(spaceBelow('.text'));
	});

	it('CONTROL: adds none to an image inside a sentence', () => {
		expect(spaceBelow('.inline')).not.toBe(spaceBelow('.text'));
	});
});
