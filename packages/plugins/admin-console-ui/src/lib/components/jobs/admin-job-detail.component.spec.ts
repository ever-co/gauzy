// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	PermissionsService: class PermissionsService {}
}));

import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, ParamMap } from '@angular/router';
import { NbSelectComponent } from '@nebular/theme';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { JobExecutionStatus, JobTrigger } from '@gauzy/contracts';
import { AdminConsolePermission } from '../../admin-console-ui.constants';
import {
	ALL_CONSOLE_PERMISSIONS,
	apiError,
	job,
	JOB_ID,
	openDialog,
	OPERATOR_ID,
	renderPage,
	run,
	runRequest,
	textOf
} from '../../testing/console-fixtures';
import { AdminJobDetailComponent } from './admin-job-detail.component';

describe('AdminJobDetailComponent', () => {
	const api = { job: jest.fn(), jobRuns: jest.fn(), changeJobControl: jest.fn(), runJob: jest.fn() };
	const toastr = { success: jest.fn() };
	let params: BehaviorSubject<ParamMap>;

	const failed = run({
		id: 'run-2',
		status: JobExecutionStatus.FAILED,
		trigger: JobTrigger.MANUAL,
		attemptCount: 2,
		lastError: 'Mail server refused',
		metadata: { sent: 3 },
		requestedById: OPERATOR_ID
	});

	beforeEach(() => {
		jest.resetAllMocks();
		params = new BehaviorSubject(convertToParamMap({ jobId: JOB_ID }));
		api.job.mockReturnValue(of(job()));
		api.jobRuns.mockReturnValue(of({ items: [run(), failed], total: 2 }));
	});

	function render(permissions = ALL_CONSOLE_PERMISSIONS) {
		const page = renderPage(AdminJobDetailComponent, {
			api,
			toastr,
			permissions,
			providers: [{ provide: ActivatedRoute, useValue: { paramMap: params } }]
		});
		const settle = async () => {
			page.fixture.detectChanges();
			await page.fixture.whenStable();
			page.fixture.detectChanges();
		};
		return {
			...page,
			settle,
			rows: () => [...page.el.querySelectorAll('[data-test="runs"] tbody tr')],
			choose: (test: string, value: string) => {
				page.fixture.debugElement
					.queryAll(By.directive(NbSelectComponent))
					.find((select) => select.nativeElement.dataset.test === test)
					?.triggerEventHandler('selectedChange', value);
				page.fixture.detectChanges();
			}
		};
	}

	/** The reads of the history, without the one read the chart is drawn from. */
	const historyReads = () => api.jobRuns.mock.calls.map(([, query]) => query).filter((query) => query.limit === 50);

	it('shows the job, its schedule and its history', () => {
		const { text, rows } = render();
		expect(api.job).toHaveBeenCalledWith(JOB_ID);
		expect(text('job-name')).toBe('Invoice reminders');
		expect(text('facts')).toContain('0 6 * * *');
		expect(text('failed-runs')).toBe('0 of 14');
		expect(rows()).toHaveLength(2);
		expect(text('run-run-2')).toContain('Failed Operator You 2 12.4 sec api-1');
	});

	it('names another operator without a name, because the API gives none', () => {
		api.jobRuns.mockReturnValue(of({ items: [{ ...failed, requestedById: 'somebody' }], total: 1 }));
		expect(render().text('run-run-2')).toContain('Another operator');
	});

	it('opens the error and the counters of a run, and only where there are any', () => {
		const { el, find, fixture } = render();
		expect(el.querySelector('[data-test="run-run-1"] button')).toBeNull();
		const toggle = el.querySelector<HTMLButtonElement>('[data-test="run-run-2"] button');
		expect(toggle?.getAttribute('aria-expanded')).toBe('false');
		toggle?.click();
		fixture.detectChanges();
		expect(toggle?.getAttribute('aria-expanded')).toBe('true');
		expect(find('run-details')?.id).toBe(toggle?.getAttribute('aria-controls'));
		expect(textOf(find('run-details'))).toBe('Error Mail server refused Counters { "sent": 3 }');
	});

	it('filters the history by state, start and days, from its newest run again', () => {
		const { choose, find, fixture } = render();
		choose('status', JobExecutionStatus.FAILED);
		choose('trigger', JobTrigger.MANUAL);
		for (const [test, day] of [
			['from', '2026-12-01'],
			['to', '2026-12-02']
		]) {
			const field = find(test) as HTMLInputElement;
			field.value = day;
			field.dispatchEvent(new Event('input'));
			fixture.detectChanges();
		}
		expect(historyReads().at(-1)).toEqual({
			status: 'FAILED',
			trigger: 'MANUAL',
			startedAfter: new Date(2026, 11, 1),
			startedBefore: new Date(2026, 11, 2, 23, 59, 59, 999),
			limit: 50,
			offset: 0
		});
	});

	it('goes through a long history a page at a time', () => {
		api.jobRuns.mockReturnValue(of({ items: [run()], total: 120 }));
		const { click, text, find } = render();
		expect(text('range')).toBe('1–50 of 120');
		click('previous');
		expect(historyReads()).toHaveLength(1);
		click('next');
		click('next');
		expect(historyReads().at(-1)?.offset).toBe(100);
		expect(text('range')).toBe('101–120 of 120');
		expect(find('next')?.getAttribute('aria-disabled')).toBe('true');
	});

	it('names the runs on screen when the next page could not be read, and asks for that page again', () => {
		api.jobRuns.mockReturnValue(of({ items: [run()], total: 120 }));
		const { click, text, find } = render();
		api.jobRuns.mockReturnValue(throwError(() => apiError(500)));
		click('next');
		expect(find('run-run-1')).not.toBeNull();
		expect(text('range')).toBe('1–50 of 120');
		api.jobRuns.mockReturnValue(of({ items: [run()], total: 120 }));
		click('next');
		expect(historyReads().at(-1)?.offset).toBe(50);
		expect(text('range')).toBe('51–100 of 120');
	});

	it('goes to the last page there is when the older runs were cleaned up meanwhile', () => {
		let total = 120;
		api.jobRuns.mockImplementation((_jobId, { offset = 0 }) =>
			of({ items: offset < total ? [run({ id: `at-${offset}` })] : [], total })
		);
		const { click, text, find } = render();
		click('next');
		click('next');
		expect(text('range')).toBe('101–120 of 120');
		total = 60;
		click('refresh');
		expect(find('run-at-50')).not.toBeNull();
		expect(find('runs-empty')).toBeNull();
		expect(text('range')).toBe('51–60 of 60');
	});

	it('draws the runs of the last 14 days, with a table of the same figures', () => {
		const now = new Date();
		api.jobRuns.mockReturnValue(
			of({
				items: [run({ startedAt: now.toISOString() }), { ...failed, startedAt: now.toISOString() }],
				total: 2
			})
		);
		const { click, find, el } = render();
		const read = api.jobRuns.mock.calls.map(([, query]) => query).find((query) => query.limit === 500);
		expect(read.startedAfter).toEqual(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 13));
		expect(read.startedBefore.getTime()).toBeGreaterThanOrEqual(now.getTime());
		expect(find('chart')?.getAttribute('role')).toBe('img');
		expect(find('chart')?.getAttribute('aria-label')).toBe(
			'Runs in this period: 1 succeeded, 1 failed, 0 other. The table below has the figures.'
		);
		expect(find('chart-table')).toBeNull();
		click('toggle-table');
		const cells = [...el.querySelectorAll('[data-test="chart-table"] tbody tr:last-child td')].map(textOf);
		expect(cells).toEqual(['1', '1', '0', '12.4 sec']);
		expect(el.querySelectorAll('[data-test="chart-table"] tbody tr')).toHaveLength(14);
	});

	it('says since when it draws a job that ran more often than one read holds', () => {
		const started = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
		api.jobRuns.mockReturnValue(of({ items: [run({ startedAt: started })], total: 9_000 }));
		expect(render().text('partial')).toMatch(/^This job runs often, so the chart starts on /);
	});

	it('pauses with the reason and the version read, then reads the job again', async () => {
		api.changeJobControl.mockReturnValue(of({ jobId: JOB_ID, paused: true, version: 4 }));
		const { click, settle } = render();
		click('toggle-pause');
		await settle();
		const dialog = openDialog();
		expect(dialog.text()).toContain('Pause Invoice reminders');
		dialog.click('confirm');
		await settle();
		expect(api.changeJobControl).not.toHaveBeenCalled();
		expect(dialog.text()).toContain('Enter a reason');

		dialog.type('  Provider is down  ');
		dialog.click('confirm');
		await settle();
		expect(api.changeJobControl).toHaveBeenCalledWith(JOB_ID, {
			paused: true,
			reason: 'Provider is down',
			version: 3
		});
		expect(toastr.success).toHaveBeenCalledWith('ADMIN_CONSOLE.JOB.PAUSED');
		expect(api.job).toHaveBeenCalledTimes(2);
	});

	it('resumes a paused job and shows why it was paused', async () => {
		api.job.mockReturnValue(
			of(
				job({
					control: {
						jobId: JOB_ID,
						paused: true,
						version: 8,
						reason: 'Provider is down',
						changedById: 'other'
					}
				})
			)
		);
		api.changeJobControl.mockReturnValue(of({ jobId: JOB_ID, paused: false, version: 9 }));
		const { click, settle, text } = render();
		expect(text('control')).toContain('Reason for the pause Provider is down Another operator');
		expect(text('toggle-pause')).toBe('Resume');
		click('toggle-pause');
		await settle();
		openDialog().type('Provider is back');
		openDialog().click('confirm');
		await settle();
		expect(api.changeJobControl).toHaveBeenCalledWith(JOB_ID, {
			paused: false,
			reason: 'Provider is back',
			version: 8
		});
		expect(toastr.success).toHaveBeenCalledWith('ADMIN_CONSOLE.JOB.RESUMED');
	});

	it('keeps the dialog and what was typed when the job was changed meanwhile, and shows the job as it is now', async () => {
		api.changeJobControl.mockReturnValue(
			throwError(() => apiError(409, 'ENTITY_VERSION_CONFLICT', 'Version 3 is old.'))
		);
		const { click, settle } = render();
		click('toggle-pause');
		await settle();
		openDialog().type('Provider is down');
		openDialog().click('confirm');
		await settle();
		expect(textOf(openDialog().find('problem'))).toBe(
			'Somebody changed this job in the meantime. Close this window and check its state. Version 3 is old.'
		);
		expect((openDialog().find('reason') as HTMLTextAreaElement).value).toBe('Provider is down');
		expect(api.job).toHaveBeenCalledTimes(2);
		expect(toastr.success).not.toHaveBeenCalled();
	});

	it('asks for a run now, and says so for a paused job', async () => {
		api.job.mockReturnValue(of(job({ control: { jobId: JOB_ID, paused: true, version: 1 } })));
		api.runJob.mockReturnValue(of(runRequest));
		const { click, settle, text } = render();
		click('run-now');
		await settle();
		expect(openDialog().text()).toContain('The job is paused. One run is started anyway');
		expect(openDialog().find('reason')).toBeNull();
		api.job.mockReturnValue(of(job({ pendingRunRequest: runRequest })));
		openDialog().click('confirm');
		await settle();
		expect(api.runJob).toHaveBeenCalledWith(JOB_ID);
		expect(text('run-requested')).toBe('Run requested');
	});

	it('says that the job is running already when the API refuses a second run', async () => {
		api.runJob.mockReturnValue(throwError(() => apiError(409, 'JOB_EXECUTION_ALREADY_RUNNING')));
		const { click, settle } = render();
		click('run-now');
		await settle();
		openDialog().click('confirm');
		await settle();
		expect(openDialog().text()).toContain('This job is running already, or a run was requested');
	});

	it('changes nothing when the dialog is cancelled', async () => {
		const { click, settle } = render();
		click('run-now');
		await settle();
		openDialog().click('cancel');
		await settle();
		expect(api.runJob).not.toHaveBeenCalled();
	});

	it('shows no action to a person who may only look', () => {
		const { find } = render([AdminConsolePermission.JOBS_VIEW]);
		expect(find('facts')).not.toBeNull();
		expect(find('toggle-pause')).toBeNull();
		expect(find('run-now')).toBeNull();
	});

	it('does not say that a job never ran while only its history knows of its runs', () => {
		api.job.mockReturnValue(of(job({ summary: null })));
		const { text, rows } = render();
		expect(rows()).toHaveLength(2);
		expect(text('facts')).toContain('Not known yet');
		expect(text('facts')).not.toContain('Never ran');
	});

	it('says that an unknown job was not found', () => {
		api.job.mockReturnValue(throwError(() => apiError(404, 'RESOURCE_NOT_FOUND')));
		const { text, find } = render();
		expect(text('notice')).toBe('Not found, it may have been removed');
		expect(find('facts')).toBeNull();
		expect(find('back')?.getAttribute('href')).toBe('/pages/settings/administration/jobs');
	});

	it('starts over when another job is opened in the same page', () => {
		const { fixture, text } = render();
		api.job.mockReturnValue(of(job({ jobId: 'mail', summary: { jobName: 'Mail retry' } })));
		params.next(convertToParamMap({ jobId: 'mail' }));
		fixture.detectChanges();
		expect(text('job-name')).toBe('Mail retry');
		expect(api.jobRuns).toHaveBeenLastCalledWith('mail', expect.anything());
	});
});
