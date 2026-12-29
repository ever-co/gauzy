// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	PermissionsService: class PermissionsService {}
}));

import { By } from '@angular/platform-browser';
import { NbSelectComponent } from '@nebular/theme';
import { of, Subject, throwError } from 'rxjs';
import { JobExecutionStatus } from '@gauzy/contracts';
import { IConsoleJob } from '../../models/admin-console.model';
import { apiError, job, renderPage, runRequest, textOf } from '../../testing/console-fixtures';
import { AdminJobsComponent } from './admin-jobs.component';

describe('AdminJobsComponent', () => {
	const api = { jobs: jest.fn() };
	const jobs: IConsoleJob[] = [
		job({ jobId: 'invoices:reminders' }),
		job({
			jobId: 'mail:retry',
			summary: {
				jobName: 'Mail retry',
				ownerPlugin: 'mail',
				scheduleDeclared: 'every:300000',
				lastStatus: JobExecutionStatus.FAILED,
				runs14d: 1_000,
				failures14d: 250,
				consecutiveFailures: 4
			}
		}),
		job({
			jobId: 'goals:sweep',
			control: { jobId: 'goals:sweep', paused: true, version: 2 },
			pendingRunRequest: runRequest
		}),
		job({ jobId: 'never:ran', summary: { jobName: 'Clean up', lastRunAt: null, lastStatus: null, runs14d: 0 } })
	];

	beforeEach(() => {
		jest.resetAllMocks();
		api.jobs.mockReturnValue(of(jobs));
	});

	function render() {
		const page = renderPage(AdminJobsComponent, { api });
		return {
			...page,
			rows: () => [...page.el.querySelectorAll('[data-test="jobs"] tbody tr')],
			ids: () => [...page.el.querySelectorAll('[data-test="jobs"] tbody .sub.mono')].map(textOf),
			choose: (test: string, value: string) => {
				page.fixture.debugElement
					.queryAll(By.directive(NbSelectComponent))
					.find((select) => select.nativeElement.dataset.test === test)
					?.triggerEventHandler('selectedChange', value);
				page.fixture.detectChanges();
			}
		};
	}

	it('lists each job with its schedule, state, last and next run and its last 14 days', () => {
		const { text, el } = render();
		const retry = text('job-mail:retry');
		expect(retry).toContain('Mail retry');
		expect(retry).toContain('Every 5 min');
		expect(retry).toContain('Failed');
		expect(retry).toContain('12.4 sec');
		expect(text('failed-mail:retry')).toBe('250 of 1,000');
		expect(text('job-invoices:reminders')).toContain('0 6 * * *');
		expect(el.querySelector('[data-test="job-mail:retry"] a')?.getAttribute('href')).toBe(
			'/pages/settings/administration/jobs/mail:retry'
		);
		expect(text('count')).toBe('4 of 4 jobs');
	});

	it('does not call a run a success because it did not fail, and says nothing of a job without a run', () => {
		// The one run of this job was cut short: the API counts it as a run, and not as a failure.
		const cutShort = { lastStatus: JobExecutionStatus.CANCELLED, runs14d: 1, failures14d: 0 };
		api.jobs.mockReturnValue(
			of([job({ jobId: 'cut', summary: cutShort }), jobs[3], job({ jobId: 'unknown', summary: null })])
		);
		const { text, el } = render();
		expect(text('failed-cut')).toBe('0 of 1');
		expect(textOf(el)).not.toContain('100%');
		expect([text('failed-never:ran'), text('failed-unknown')]).toEqual(['–', '–']);
	});

	it('says that a paused job is paused and shows no next run for it', () => {
		const { find, text } = render();
		expect(text('job-goals:sweep')).toContain('Paused Run requested');
		expect(textOf(find('job-goals:sweep')?.children[5] ?? null)).toBe('–');
	});

	it('lists a job nothing is known of yet by its ID, and does not say that it never ran', () => {
		api.jobs.mockReturnValue(of([jobs[3], job({ jobId: 'only:controlled', summary: null })]));
		const { text, choose, ids } = render();
		expect(text('job-never:ran')).toContain('Never ran');
		expect(text('job-only:controlled')).toContain('only:controlled only:controlled No schedule Not known yet');
		choose('state', 'never');
		expect(ids()).toEqual(['never:ran']);
	});

	it('filters by text, state and plugin, and clears the filters', () => {
		const { find, fixture, ids, choose, click, text } = render();
		const search = find('search') as HTMLInputElement;
		search.value = 'MAIL';
		search.dispatchEvent(new Event('input'));
		fixture.detectChanges();
		expect(ids()).toEqual(['mail:retry']);
		click('clear-filters');
		expect(ids()).toHaveLength(4);

		choose('state', 'failing');
		expect(ids()).toEqual(['mail:retry']);
		choose('state', 'paused');
		expect(ids()).toEqual(['goals:sweep']);
		choose('state', 'never');
		expect(ids()).toEqual(['never:ran']);

		choose('state', 'all');
		choose('owner', 'mail');
		expect(ids()).toEqual(['mail:retry']);
		choose('state', 'paused');
		expect(text('empty')).toBe('Nothing matches these filters');
		expect(text('count')).toBe('0 of 4 jobs');
	});

	it('keeps the list on screen while it is read again', () => {
		const { click, rows, find } = render();
		api.jobs.mockReturnValue(new Subject());
		click('refresh');
		expect(rows()).toHaveLength(4);
		expect(find('loading')).toBeNull();
	});

	it('says that nothing was reported yet', () => {
		api.jobs.mockReturnValue(of([]));
		expect(render().text('empty')).toBe('No process has reported a job yet');
	});

	it.each([
		[apiError(403), 'You do not have permission to see this page'],
		[apiError(403, 'ADMIN_OPERATOR_REQUIRED'), 'Only the operator of this installation can open this page'],
		[apiError(404), 'The administration console is not turned on']
	])('turns a refusal into a plain sentence', (error, sentence) => {
		api.jobs.mockReturnValue(throwError(() => error));
		const { text, find } = render();
		expect(text('notice')).toBe(sentence);
		expect(find('jobs')).toBeNull();
		expect(find('retry')).toBeNull();
	});

	it('names what to do when no operator is named', () => {
		api.jobs.mockReturnValue(throwError(() => apiError(403, 'ADMIN_OPERATOR_NOT_NAMED')));
		expect(render().text('notice')).toContain('Name the operators in EVER_OPERATOR_USER_IDS on the server.');
	});

	it('offers to try again after a failure', () => {
		api.jobs.mockReturnValue(throwError(() => apiError(500)));
		const { click, rows, find } = render();
		api.jobs.mockReturnValue(of(jobs));
		click('retry');
		expect(rows()).toHaveLength(4);
		expect(find('notice')).toBeNull();
	});
});
