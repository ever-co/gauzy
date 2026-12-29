import { cycle, onDay, renderPage, textOf } from '../../testing/subscription-fixtures';
import { BillingHeatMapComponent } from './billing-heat-map.component';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

describe('BillingHeatMapComponent', () => {
	beforeEach(() => onDay('2026-12-28T12:00:00.000Z'));
	afterEach(() => jest.useRealTimers());

	const cycles = [
		cycle({ id: 'december', status: 'FAILED', periodStart: '2026-12-10T12:00:00.000Z' }),
		cycle({ id: 'november', status: 'PAID', periodStart: '2026-11-10T12:00:00.000Z' }),
		cycle({ id: 'last-year', status: 'PAID', periodStart: '2025-12-10T12:00:00.000Z' })
	];

	function draw(picked: string | null = null) {
		const page = renderPage(BillingHeatMapComponent, { api: {}, inputs: { cycles, picked } });
		document.body.appendChild(page.el);
		const picks: (string | null)[] = [];
		page.fixture.componentInstance.pick.subscribe((month) => picks.push(month));
		const square = (month: string) => page.el.querySelector<HTMLButtonElement>(`[data-month="${month}"]`);
		return {
			...page,
			picks,
			square,
			press: (key: string) => {
				document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
				page.settle();
				return document.activeElement?.getAttribute('data-month');
			},
			stops: () =>
				Array.from(page.el.querySelectorAll('button[tabindex="0"]'), (one) => one.getAttribute('data-month'))
		};
	}

	it('names every month with its outcome and amount, so that nothing is told by color alone', () => {
		const { square, el } = draw();
		expect(square('2026-12')?.getAttribute('aria-label')).toBe('December 2026: Failed, €29.50');
		expect(square('2026-12')?.dataset['outcome']).toBe('FAILED');
		expect(square('2026-10')?.getAttribute('aria-label')).toBe('October 2026: no bill');
		expect(el.querySelectorAll('button[data-month]')).toHaveLength(36);
	});

	it('explains the outcomes it draws, and no others', () => {
		const { el } = draw();
		expect(Array.from(el.querySelectorAll('[data-test="legend"] li'), textOf)).toEqual(['Paid', 'Failed']);
	});

	it('is one stop of the Tab key, on the newest month that was billed', () => {
		expect(draw().stops()).toEqual(['2026-12']);
	});

	it('is walked with the arrow keys, Home and End', () => {
		const { square, press, stops } = draw();
		square('2026-12')?.focus();
		expect(press('ArrowLeft')).toBe('2026-11');
		expect(press('ArrowDown')).toBe('2025-11');
		expect(press('ArrowRight')).toBe('2025-12');
		expect(press('ArrowUp')).toBe('2026-12');
		expect(press('ArrowDown')).toBe('2025-12');
		expect(press('ArrowRight')).toBe('2026-01');
		expect(press('End')).toBe('2026-12');
		expect(press('Home')).toBe('2026-01');
		expect(press('ArrowUp')).toBe('2026-01');
		expect(stops()).toEqual(['2026-01']);
	});

	it('is walked the other way in a language written from right to left', () => {
		const { el, square, press } = draw();
		// The app sets the direction on the page; the browser of the specs does not pass it down.
		el.style.direction = 'rtl';
		square('2026-12')?.focus();
		expect(press('ArrowRight')).toBe('2026-11');
	});

	it('picks a month that was billed, and lets it go when it is chosen again', () => {
		const first = draw();
		first.square('2026-11')?.click();
		first.square('2026-10')?.click();
		expect(first.picks).toEqual(['2026-11']);
	});

	it('lets a picked month go', () => {
		const { square, picks } = draw('2026-11');
		expect(square('2026-11')?.getAttribute('aria-pressed')).toBe('true');
		square('2026-11')?.click();
		expect(picks).toEqual([null]);
	});
});
