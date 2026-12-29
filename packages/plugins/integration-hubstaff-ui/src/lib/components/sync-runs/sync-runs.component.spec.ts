import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NgxPermissionsService } from 'ngx-permissions';
import { NEVER, Observable, of, Subject, throwError } from 'rxjs';
import { HubstaffRunOutcome, IHubstaffOrganization, IHubstaffRun, IHubstaffRunPage } from '@gauzy/contracts';
import { ErrorHandlingService, HubstaffService } from '@gauzy/ui-core/core';
import { HUBSTAFF_RUN_POLL_MS } from './hubstaff-run.model';
import { HubstaffSyncRunsComponent } from './sync-runs.component';

const CONNECTION = '11111111-1111-4111-8111-111111111111';
const OTHER_CONNECTION = '22222222-2222-4222-8222-222222222222';

const runOf = (id: string, over: Partial<IHubstaffRun> = {}): IHubstaffRun =>
	({
		id,
		status: 'RUNNING',
		step: 'tasks',
		hubstaffOrganizationId: '3',
		start: '2026-03-01',
		end: '2026-03-31',
		full: false,
		counts: {},
		issues: [],
		issuesNotListed: 0,
		createdAt: new Date('2026-04-01T08:00:00Z'),
		...over
	}) as IHubstaffRun;

const ended = (id: string, outcome = HubstaffRunOutcome.SUCCEEDED, over: Partial<IHubstaffRun> = {}) =>
	runOf(id, { status: 'COMPLETED', outcome, step: undefined, ...over });

const refusal = (status: number) => new HttpErrorResponse({ status });

describe('HubstaffSyncRunsComponent', () => {
	let fixture: ComponentFixture<HubstaffSyncRunsComponent>;
	let component: HubstaffSyncRunsComponent;
	let getRuns: jest.Mock;
	let getRun: jest.Mock;
	let cancelRun: jest.Mock;
	let handleError: jest.Mock;
	let endings: IHubstaffRun[];

	function open(items: IHubstaffRun[] = [], nextCursor?: string) {
		getRuns.mockReturnValueOnce(of({ items, nextCursor }));
		fixture = TestBed.createComponent(HubstaffSyncRunsComponent);
		component = fixture.componentInstance;
		fixture.componentRef.setInput('integrationId', CONNECTION);
		fixture.componentRef.setInput('organizations', [{ id: 3, name: 'Studio' } as unknown as IHubstaffOrganization]);
		endings = [];
		component.ended.subscribe((run) => endings.push(run));
		fixture.detectChanges();
	}

	const query = (name: string) => (fixture.nativeElement as HTMLElement).querySelector(`[data-test="${name}"]`);
	const queryAll = (name: string) =>
		Array.from((fixture.nativeElement as HTMLElement).querySelectorAll(`[data-test="${name}"]`));
	const textOf = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim();

	function click(name: string) {
		(query(name) as HTMLButtonElement).click();
		fixture.detectChanges();
	}

	/** The permission directive answers later, by promises. */
	async function permissionsRead() {
		for (let turn = 0; turn < 20; turn++) {
			await Promise.resolve();
		}
		fixture.detectChanges();
	}

	/** Lets the panel read the live run a number of times. */
	function pass(polls: number) {
		jest.advanceTimersByTime(HUBSTAFF_RUN_POLL_MS * polls);
		fixture.detectChanges();
	}

	beforeEach(() => {
		jest.useFakeTimers();
		getRuns = jest.fn((): Observable<IHubstaffRunPage> => of({ items: [] }));
		getRun = jest.fn((_connection: string, id: string): Observable<IHubstaffRun> => of(runOf(id)));
		cancelRun = jest.fn((_connection: string, id: string): Observable<IHubstaffRun> => of(runOf(id)));
		handleError = jest.fn();
		TestBed.configureTestingModule({
			imports: [HubstaffSyncRunsComponent],
			providers: [
				{ provide: HubstaffService, useValue: { getRuns, getRun, cancelRun } },
				{ provide: ErrorHandlingService, useValue: { handleError } }
			]
		});
		TestBed.inject(NgxPermissionsService).loadPermissions(['INTEGRATION_EDIT']);
	});

	afterEach(() => {
		fixture?.destroy();
		jest.useRealTimers();
	});

	describe('the list', () => {
		it('lists the runs as the server orders them, with their outcome, days and counts', () => {
			open([
				ended('b', HubstaffRunOutcome.RATE_LIMITED, {
					full: true,
					counts: { activity: 120, project: 3, other: 1 }
				}),
				ended('a')
			]);

			expect(getRuns).toHaveBeenCalledWith(CONNECTION);
			expect(queryAll('status').map(textOf)).toEqual([
				'INTEGRATIONS.HUBSTAFF_PAGE.RUNS.OUTCOMES.RATE_LIMITED',
				'INTEGRATIONS.HUBSTAFF_PAGE.RUNS.OUTCOMES.SUCCEEDED'
			]);
			expect(queryAll('count').map(textOf)).toEqual([
				'INTEGRATIONS.HUBSTAFF_PAGE.RUNS.COUNTS.PROJECT: 3',
				'INTEGRATIONS.HUBSTAFF_PAGE.RUNS.COUNTS.ACTIVITY: 120',
				'other: 1'
			]);
			expect(textOf(query('run-b'))).toContain('Studio');
			expect(textOf(query('run-b'))).toContain('RUNS.FULL');
			expect(textOf(query('run-a'))).not.toContain('RUNS.FULL');
		});

		it('names the step a live run is in, and the one a failed run stopped at', () => {
			open([runOf('b', { step: 'activities' }), ended('a', HubstaffRunOutcome.FAILED, { step: 'time' })]);

			expect(textOf(queryAll('status')[0])).toBe('INTEGRATIONS.HUBSTAFF_PAGE.RUNS.STEPS.ACTIVITIES');
			expect(queryAll('stopped-at')).toHaveLength(1);
			expect(query('run-a')?.querySelector('[data-test="stopped-at"]')).not.toBeNull();
		});

		it('says so when there is no run yet', () => {
			open();

			expect(query('empty')).not.toBeNull();
			expect(query('runs')).toBeNull();
		});

		it('says when the runs could not be read, and reads them again on request', () => {
			getRuns.mockReturnValueOnce(throwError(() => refusal(500)));
			open();
			expect(query('load-failed')?.getAttribute('role')).toBe('alert');
			expect(query('empty')).toBeNull();

			getRuns.mockReset().mockReturnValue(of({ items: [ended('a')] }));
			click('retry');

			expect(query('load-failed')).toBeNull();
			expect(query('run-a')).not.toBeNull();
		});

		it('reads the runs before by cursor, once each, until there are no more', () => {
			open([ended('c'), ended('b')], 'before-b');
			getRuns.mockReturnValueOnce(of({ items: [ended('b'), ended('a')] }));

			click('more');

			expect(getRuns).toHaveBeenLastCalledWith(CONNECTION, 'before-b');
			expect(component.runs().map(({ id }) => id)).toEqual(['c', 'b', 'a']);
			expect(query('more')).toBeNull();
		});
	});

	describe('the records left', () => {
		const LEFT = ended('a', HubstaffRunOutcome.SUCCEEDED, {
			issues: [
				{ entity: 'TimeLog', sourceId: '77', reason: 'locked' },
				{ entity: 'Client', sourceId: '12', reason: 'several-contacts-have-its-name' },
				{ entity: 'Other', reason: 'a-new-reason' }
			] as IHubstaffRun['issues'],
			issuesNotListed: 40
		});

		it('shows them with their reasons, and how many are not listed', () => {
			open([LEFT]);
			expect(query('issues')).toBeNull();
			expect(query('toggle-issues')?.getAttribute('aria-expanded')).toBe('false');

			click('toggle-issues');

			expect(query('toggle-issues')?.getAttribute('aria-expanded')).toBe('true');
			expect(query('issues')?.id).toBe(query('toggle-issues')?.getAttribute('aria-controls'));
			expect(queryAll('issue').map(textOf)).toEqual([
				'INTEGRATIONS.HUBSTAFF_PAGE.ISSUES.KINDS.TIME_LOG 77 INTEGRATIONS.HUBSTAFF_PAGE.ISSUES.REASONS.LOCKED',
				'INTEGRATIONS.HUBSTAFF_PAGE.ISSUES.KINDS.CLIENT 12 INTEGRATIONS.HUBSTAFF_PAGE.ISSUES.REASONS.SEVERAL_CONTACTS',
				'Other – a-new-reason'
			]);
			expect(query('not-listed')).not.toBeNull();
			expect(component.issueCountOf(LEFT)).toBe(43);
		});

		it('offers nothing to open where every record was imported', () => {
			open([ended('a')]);

			expect(query('toggle-issues')).toBeNull();
		});
	});

	describe('a live run', () => {
		it('is read every five seconds until it ends, and then no more', () => {
			open([runOf('b'), ended('a')]);
			expect(getRun).not.toHaveBeenCalled();

			getRun.mockReturnValueOnce(of(runOf('b', { step: 'time', counts: { activity: 5 } })));
			pass(1);
			expect(getRun).toHaveBeenCalledTimes(1);
			expect(getRun).toHaveBeenCalledWith(CONNECTION, 'b');
			expect(textOf(queryAll('status')[0])).toBe('INTEGRATIONS.HUBSTAFF_PAGE.RUNS.STEPS.TIME');
			expect(endings).toEqual([]);

			getRun.mockReturnValueOnce(of(ended('b')));
			pass(1);
			expect(endings.map(({ id }) => id)).toEqual(['b']);
			expect(textOf(query('announced'))).toBe('INTEGRATIONS.HUBSTAFF_PAGE.RUNS.OUTCOMES.SUCCEEDED');

			pass(5);
			expect(getRun).toHaveBeenCalledTimes(2);
		});

		it('is not read any more once the panel is closed', () => {
			open([runOf('b')]);
			pass(1);

			fixture.destroy();
			jest.advanceTimersByTime(HUBSTAFF_RUN_POLL_MS * 5);

			expect(getRun).toHaveBeenCalledTimes(1);
		});

		it('stays ended when a list asked for before its end answers after it', () => {
			open([runOf('b')]);
			const late = new Subject<IHubstaffRunPage>();
			getRuns.mockReturnValueOnce(late);
			component.reload();
			getRun.mockReturnValueOnce(of(ended('b')));
			pass(1);

			late.next({ items: [runOf('b')] });
			pass(2);

			expect(component.runs().map(({ outcome }) => outcome)).toEqual([HubstaffRunOutcome.SUCCEEDED]);
			expect(getRun).toHaveBeenCalledTimes(1);
			expect(endings.map(({ id }) => id)).toEqual(['b']);
		});

		it('is followed again when a failed run was retried', () => {
			open([ended('b', HubstaffRunOutcome.FAILED)]);
			getRuns.mockReturnValueOnce(of({ items: [runOf('b')] }));

			component.reload();
			pass(1);

			expect(component.hasLiveRun()).toBe(true);
			expect(getRun).toHaveBeenCalledTimes(1);
		});

		it('is not looked for while every run has ended', () => {
			open([ended('a')]);

			pass(5);

			expect(getRun).not.toHaveBeenCalled();
		});

		it('is read once at a time, and a read that never answers does not end that', () => {
			open([runOf('b')]);
			getRun.mockReturnValueOnce(NEVER);

			pass(3);
			expect(getRun).toHaveBeenCalledTimes(1);

			pass(3);
			expect(getRun.mock.calls.length).toBeGreaterThan(1);
		});

		it('is read on after failed reads, says so after three in a row, and takes it back', () => {
			open([runOf('b')]);
			getRun.mockReturnValue(throwError(() => refusal(503)));

			pass(2);
			expect(query('progress-lost')).toBeNull();
			pass(1);
			expect(query('progress-lost')).not.toBeNull();

			getRun.mockReturnValue(of(runOf('b')));
			pass(1);
			expect(query('progress-lost')).toBeNull();
			expect(getRun).toHaveBeenCalledTimes(4);
		});

		it.each([401, 403, 404])('is read no more after a %s', (status) => {
			open([runOf('b')]);
			getRun.mockReturnValue(throwError(() => refusal(status)));

			pass(5);

			expect(getRun).toHaveBeenCalledTimes(1);
			expect(query('progress-lost')).not.toBeNull();

			// Until the list, read again, still has it
			getRun.mockReturnValue(of(runOf('b')));
			getRuns.mockReturnValueOnce(of({ items: [runOf('b')] }));
			component.reload();
			pass(1);
			expect(getRun).toHaveBeenCalledTimes(2);
			expect(query('progress-lost')).toBeNull();
		});
	});

	describe('a run started elsewhere on the page', () => {
		it('is shown first and followed', () => {
			open([ended('a')]);

			component.follow(runOf('b', { status: 'PENDING', step: undefined }));
			fixture.detectChanges();

			expect(component.runs().map(({ id }) => id)).toEqual(['b', 'a']);
			expect(textOf(queryAll('status')[0])).toBe('INTEGRATIONS.HUBSTAFF_PAGE.RUNS.WAITING');
			pass(1);
			expect(getRun).toHaveBeenCalledWith(CONNECTION, 'b');
		});

		it('is not listed twice when the live run was here already', () => {
			open([runOf('b'), ended('a')]);

			component.follow(runOf('b', { step: 'time' }));

			expect(component.runs().map(({ id }) => id)).toEqual(['b', 'a']);
		});

		it('is not lost to a list asked for before it was started', () => {
			const late = new Subject<IHubstaffRunPage>();
			open([ended('a'), ended('0')]);
			getRuns.mockReturnValueOnce(late);
			component.reload();
			getRuns.mockReturnValueOnce(of({ items: [runOf('b'), ended('a'), ended('0')] }));

			component.follow(runOf('b'));
			late.next({ items: [ended('a'), ended('0')] });

			expect(component.runs().map(({ id }) => id)).toEqual(['b', 'a', '0']);
		});
	});

	describe('cancel', () => {
		it('is offered for the live run only', async () => {
			open([runOf('b'), ended('a')]);
			await permissionsRead();

			expect(queryAll('cancel')).toHaveLength(1);
			expect(query('run-b')?.querySelector('[data-test="cancel"]')).not.toBeNull();
		});

		it('is not offered to a user who may not edit integrations', async () => {
			TestBed.inject(NgxPermissionsService).flushPermissions();

			open([runOf('b')]);
			await permissionsRead();

			expect(query('run-b')).not.toBeNull();
			expect(query('cancel')).toBeNull();
		});

		it('asks once and shows the run as stopping until it ends', async () => {
			open([runOf('b')]);
			await permissionsRead();

			click('cancel');

			expect(cancelRun).toHaveBeenCalledTimes(1);
			expect(cancelRun).toHaveBeenCalledWith(CONNECTION, 'b');
			expect(textOf(query('status'))).toBe('INTEGRATIONS.HUBSTAFF_PAGE.RUNS.CANCELING');
			expect((query('cancel') as HTMLButtonElement).disabled).toBe(true);

			getRun.mockReturnValueOnce(of(ended('b', HubstaffRunOutcome.CANCELLED)));
			pass(1);
			expect(textOf(query('status'))).toBe('INTEGRATIONS.HUBSTAFF_PAGE.RUNS.OUTCOMES.CANCELLED');
			expect(query('cancel')).toBeNull();
		});

		it('reads the runs again when the run had already ended', async () => {
			open([runOf('b')]);
			await permissionsRead();
			cancelRun.mockReturnValueOnce(throwError(() => refusal(409)));
			getRuns.mockReturnValueOnce(of({ items: [ended('b')] }));

			click('cancel');

			expect(handleError).not.toHaveBeenCalled();
			expect(textOf(query('status'))).toBe('INTEGRATIONS.HUBSTAFF_PAGE.RUNS.OUTCOMES.SUCCEEDED');
			expect(endings.map(({ id }) => id)).toEqual(['b']);
		});

		it('does not bring a run back that ended before the answer came', async () => {
			open([runOf('b')]);
			await permissionsRead();
			const answer = new Subject<IHubstaffRun>();
			cancelRun.mockReturnValueOnce(answer);
			click('cancel');
			getRun.mockReturnValueOnce(of(ended('b', HubstaffRunOutcome.CANCELLED)));
			pass(1);

			answer.next(runOf('b'));
			pass(2);

			expect(component.hasLiveRun()).toBe(false);
			expect(endings).toHaveLength(1);
		});

		it.each([409, 500])('says nothing of a refusal (%i) for the connection shown before', async (status) => {
			open([runOf('b')]);
			await permissionsRead();
			const answer = new Subject<IHubstaffRun>();
			cancelRun.mockReturnValueOnce(answer);
			click('cancel');
			fixture.componentRef.setInput('integrationId', OTHER_CONNECTION);
			fixture.detectChanges();
			const reads = getRuns.mock.calls.length;

			answer.error(refusal(status));

			expect(handleError).not.toHaveBeenCalled();
			expect(getRuns).toHaveBeenCalledTimes(reads);
		});

		it('can be asked again after it failed', async () => {
			open([runOf('b')]);
			await permissionsRead();
			cancelRun.mockReturnValueOnce(throwError(() => refusal(500)));

			click('cancel');

			expect(handleError).toHaveBeenCalledTimes(1);
			expect((query('cancel') as HTMLButtonElement).disabled).toBe(false);
		});
	});

	it('shows the runs of another connection without those of the one before', () => {
		open([runOf('b')]);
		getRuns.mockReturnValueOnce(of({ items: [ended('z')] }));

		fixture.componentRef.setInput('integrationId', OTHER_CONNECTION);
		fixture.detectChanges();
		pass(3);

		expect(component.runs().map(({ id }) => id)).toEqual(['z']);
		expect(getRun).not.toHaveBeenCalled();
	});

	it('reads the earlier runs of another connection while those of the one before are still awaited', () => {
		open([ended('b')], 'before-b');
		const late = new Subject<IHubstaffRunPage>();
		getRuns
			.mockReturnValueOnce(late)
			.mockReturnValueOnce(of({ items: [ended('z')], nextCursor: 'before-z' }))
			.mockReturnValueOnce(of({ items: [ended('y')] }));
		click('more');

		fixture.componentRef.setInput('integrationId', OTHER_CONNECTION);
		fixture.detectChanges();
		click('more');
		late.next({ items: [ended('a')] });

		expect(component.runs().map(({ id }) => id)).toEqual(['z', 'y']);
	});
});
