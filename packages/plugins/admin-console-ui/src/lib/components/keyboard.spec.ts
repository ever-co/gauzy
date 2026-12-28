// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	PermissionsService: class PermissionsService {}
}));

import { Type } from '@angular/core';
import { of } from 'rxjs';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { JobExecutionStatus } from '@gauzy/contracts';
import {
	appTexts,
	job,
	JOB_ID,
	letter,
	openDialog,
	queues,
	renderPage,
	run,
	runRequest,
	worker
} from '../testing/console-fixtures';
import { AdminDeadLettersComponent } from './dead-letters/admin-dead-letters.component';
import { AdminJobDetailComponent } from './jobs/admin-job-detail.component';
import { AdminJobsComponent } from './jobs/admin-jobs.component';
import { AdminOverviewComponent } from './overview/admin-overview.component';
import { AdminQueuesComponent } from './queues/admin-queues.component';
import { AdminWorkersComponent } from './workers/admin-workers.component';

const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]';

/** Every page of the console, used without a pointer. */
describe('The console by keyboard', () => {
	const api = {
		job: () => of(job()),
		jobs: () => of([job(), job({ jobId: 'mail', control: { jobId: 'mail', paused: true, version: 1 } })]),
		jobRuns: () =>
			of({
				items: [
					run({ startedAt: new Date().toISOString(), status: JobExecutionStatus.FAILED, lastError: 'Down' })
				],
				total: 90
			}),
		runJob: () => of(runRequest),
		workers: () => of([worker()]),
		queues: () => of(queues()),
		deadLetters: () => of({ items: [letter('a'), letter('b')], total: 90 }),
		deadLetter: () => of({ ...letter('a'), payload: {}, metadata: {} })
	};

	const pages: [string, Type<unknown>][] = [
		['overview', AdminOverviewComponent],
		['jobs', AdminJobsComponent],
		['job', AdminJobDetailComponent],
		['workers', AdminWorkersComponent],
		['queues', AdminQueuesComponent],
		['failed jobs', AdminDeadLettersComponent]
	];

	function render<T>(page: Type<T>) {
		const rendered = renderPage(page, {
			api,
			toastr: { success: jest.fn() },
			providers: [{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ jobId: JOB_ID })) } }]
		});
		document.body.appendChild(rendered.el);
		return rendered;
	}

	/** The name a screen reader says for a control. */
	function nameOf(element: Element): string {
		const label = element.closest('label') ?? document.querySelector(`label[for="${element.id || 'none'}"]`);
		return (element.getAttribute('aria-label') ?? (element.textContent || label?.textContent) ?? '').trim();
	}

	afterEach(() => {
		jest.restoreAllMocks();
		document.body.innerHTML = '';
	});

	it.each(pages)('the %s page: every control is reachable, in reading order, and has a name', (_name, page) => {
		const { el } = render(page);
		const controls = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)];
		expect(controls.length).toBeGreaterThan(0);
		for (const control of controls) {
			expect(control.tabIndex).toBe(0);
			expect(nameOf(control)).not.toBe('');
			// Disabled controls drop the focus; the console says `aria-disabled` instead.
			expect(control.hasAttribute('disabled')).toBe(false);
		}
	});

	it.each(pages)('the %s page: nothing but a control answers a click', (_name, page) => {
		const added: Element[] = [];
		const listen = Element.prototype.addEventListener;
		const spy = jest.spyOn(Element.prototype, 'addEventListener').mockImplementation(function (
			this: Element,
			...args: Parameters<typeof listen>
		) {
			if (args[0] === 'click') added.push(this);
			return listen.apply(this, args);
		});
		const { el } = render(page);
		spy.mockRestore();
		const ours = added.filter((element) => el.contains(element) && !element.closest('nb-select'));
		expect(ours.filter((element) => !element.matches('a, button, input, [nbButton]'))).toEqual([]);
	});

	it.each(pages)('the %s page: a table that scrolls takes the focus and is named', (_name, page) => {
		const { el } = render(page);
		for (const table of el.querySelectorAll('table')) {
			const panel = table.closest<HTMLElement>('[role="region"]');
			expect(panel?.tabIndex).toBe(0);
			expect(panel?.getAttribute('aria-label')).toBeTruthy();
			expect(table.querySelectorAll('thead th:not([scope="col"])')).toHaveLength(0);
		}
	});

	it.each(pages)('the %s page: no text is left untranslated', (_name, page) => {
		expect(Object.keys(appTexts('en'))).toContain('ADMIN_CONSOLE');
		const { el } = render(page);
		const spoken = [...el.querySelectorAll('[aria-label]')].map((one) => one.getAttribute('aria-label'));
		expect(`${el.textContent} ${spoken.join(' ')}`).not.toMatch(/ADMIN_CONSOLE|BUTTONS\.|MENU\./);
	});

	it('keeps the focus on the pager while the next page loads, even on the last page', () => {
		const { find, click } = render(AdminDeadLettersComponent);
		const next = find('next') as HTMLButtonElement;
		next.focus();
		click('next');
		expect(find('next')).toBe(next);
		expect(document.activeElement).toBe(next);
		expect(next.getAttribute('aria-disabled')).toBe('true');
	});

	it('moves the focus into a dialog, closes it with Escape, and gives the focus back', async () => {
		// jsdom lays nothing out, and the dialog moves the focus only to a control that takes up room.
		jest.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
		const runJob = jest.spyOn(api, 'runJob');
		const { find, fixture } = render(AdminJobDetailComponent);
		const button = find('run-now') as HTMLButtonElement;
		button.focus();
		button.click();
		fixture.detectChanges();
		await fixture.whenStable();
		const { dialog } = openDialog();
		expect(dialog?.getAttribute('role')).toBe('dialog');
		expect(dialog?.contains(document.activeElement)).toBe(true);

		dialog?.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', keyCode: 27, bubbles: true }));
		fixture.detectChanges();
		await fixture.whenStable();
		expect(openDialog().dialog).toBeNull();
		expect(document.activeElement).toBe(button);
		expect(runJob).not.toHaveBeenCalled();
	});
});
