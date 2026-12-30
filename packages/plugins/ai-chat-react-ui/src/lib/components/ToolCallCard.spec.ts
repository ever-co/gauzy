import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ToolCallCard, type ToolCallCardProps } from './ToolCallCard';

describe('ToolCallCard', () => {
	let host: HTMLElement;
	let root: Root;
	const input = { title: 'Pay the invoice', projectId: 'p-1' };

	const show = (props: Partial<ToolCallCardProps>): void => {
		act(() => root.render(createElement(ToolCallCard, { toolName: 'create_task', state: '', input, ...props })));
	};
	const header = (): HTMLElement | null => host.querySelector('.gz-ai-chat-tool-row');

	beforeEach(() => {
		(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		host = document.createElement('div');
		root = createRoot(host);
	});

	afterEach(() => act(() => root.unmount()));

	it('shows what will be sent, above the buttons, while it waits for approval', () => {
		show({ state: 'approval-requested' });
		const text = host.textContent ?? '';
		expect(text).toContain('Pay the invoice');
		expect(text.indexOf('Pay the invoice')).toBeLessThan(text.indexOf('Reject'));
		expect(header()?.getAttribute('aria-expanded')).toBe('true');
	});

	it('can still be folded while it waits', () => {
		show({ state: 'approval-requested' });
		act(() => header()?.click());
		expect(host.textContent).not.toContain('Pay the invoice');
		expect(host.textContent).toContain('Approve');
	});

	it('stays folded for a step that needs no decision, and folds once decided', () => {
		show({ state: 'approval-requested' });
		show({ state: 'output-available', output: { ok: true } });
		expect(host.textContent).not.toContain('Pay the invoice');
		act(() => header()?.click());
		expect(host.textContent).toContain('Pay the invoice');
	});
});
