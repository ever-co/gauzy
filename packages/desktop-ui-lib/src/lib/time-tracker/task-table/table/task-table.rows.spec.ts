// cspell:ignore valuenow
import { HttpClient, HttpParams, HttpResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ITask, IUser } from '@gauzy/contracts';
import { NbOverlayContainerAdapter } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import { ElectronService } from '../../../electron/services';
import { Store } from '../../../services';
import { TaskSelectorStore } from '../../../shared/features/task-selector/+state/task-selector.store';
import { TimeTrackerService } from '../../time-tracker.service';
import { TaskTableQuery } from '../+state/task-table.query';
import { SearchTermStore } from '../search/+state/search-term.store';
import { TaskTableComponent } from './task-table.component';

/** The Tasks tab over a server with 23 tasks: 10 on a page. */
describe('TaskTableComponent, with tasks', () => {
	let tasks: ITask[];
	let store: Store;
	let get: jest.SpyInstance;
	let getTasksStatistics: jest.SpyInstance;
	let table: TaskTableQuery;
	let fixture: ComponentFixture<TaskTableComponent>;
	let now: number;

	const task = (id: string | number, title = `Task ${id}`) =>
		({ id: `task-${id}`, title, number: 1, status: 'open', estimate: 3600, duration: 900 }) as unknown as ITask;

	beforeEach(async () => {
		// Not the clock's own Date: the stores freeze a date they hold, and the constructor its instances point to with it
		jest.useFakeTimers({ doNotFake: ['Date'] });
		now = Date.now();
		jest.spyOn(Date, 'now').mockImplementation(() => now);
		await TestBed.configureTestingModule({
			imports: [TaskTableComponent]
		}).compileComponents();
		TestBed.inject(NbOverlayContainerAdapter).setContainer(document.body); // as <nb-layout> does
		TestBed.inject(TranslateService).setTranslation('en', {
			TASKS_PAGE: { HEADER: 'Tasks' },
			TIMER_TRACKER: {
				TASK_TABLE: {
					ROW: 'Task: {{ task }}',
					STATUS: 'Status: {{ status }}',
					SHOW_DETAILS: 'Show details: {{ task }}',
					EDIT_ESTIMATE: 'Edit estimate',
					HOURS_TENS: 'Hours, first digit'
				}
			},
			TASK_VIEW: { CHANGE_STATUS: 'Change status' },
			MENU: { IMPORT_EXPORT: { PROGRESS: 'Progress' } }
		});
		TestBed.inject(TranslateService).use('en');

		store = TestBed.inject(Store);
		store.tenantId = 'tenant-1';
		store.organizationId = 'organization-1';
		store.user = { id: 'user-1', employee: { id: 'employee-1' } } as IUser;
		store.isOffline = false;

		tasks = Array.from({ length: 23 }, (_, index) => task(index + 1));
		get = jest.spyOn(TestBed.inject(HttpClient), 'get').mockImplementation(((
			_url: string,
			{ params }: { params: HttpParams }
		) => {
			const take = Number(params.get('take'));
			const first = (Number(params.get('skip')) - 1) * take;
			return of(new HttpResponse({ body: { items: tasks.slice(first, first + take), total: tasks.length } }));
		}) as never);
		getTasksStatistics = jest
			.spyOn(TestBed.inject(TimeTrackerService), 'getTasksStatistics')
			.mockResolvedValue([] as never);
		jest.spyOn(TestBed.inject(ElectronService).ipcRenderer, 'invoke').mockResolvedValue(undefined);
		table = TestBed.inject(TaskTableQuery);

		fixture = TestBed.createComponent(TaskTableComponent);
		document.body.appendChild(fixture.nativeElement);
		fixture.detectChanges();
		await settle();
	});

	afterEach(() => {
		fixture.destroy();
		jest.useRealTimers();
		jest.restoreAllMocks();
	});

	async function wait(seconds: number): Promise<void> {
		now += seconds * 1000;
		await jest.advanceTimersByTimeAsync(seconds * 1000);
		fixture.detectChanges();
	}

	async function settle(): Promise<void> {
		await jest.advanceTimersByTimeAsync(0);
		fixture.detectChanges();
	}

	async function focusWindow(): Promise<void> {
		window.dispatchEvent(new FocusEvent('focus'));
		await settle();
	}

	const element = (): HTMLElement => fixture.nativeElement;
	const rows = () => Array.from(element().querySelectorAll<HTMLElement>('tr.angular2-smart-row'));
	const labels = () => rows().map((row) => row.getAttribute('aria-label'));
	const selectedLabels = () =>
		rows()
			.filter((row) => row.getAttribute('aria-selected') === 'true')
			.map((row) => row.getAttribute('aria-label'));
	const focused = () => document.activeElement as HTMLElement;

	function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
		const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
		focused().dispatchEvent(event);
		fixture.detectChanges();
		return event;
	}

	async function goToPage(page: number): Promise<void> {
		fixture.componentInstance.smartTableSource.setPage(page);
		await settle();
	}

	describe('read again in the background', () => {
		beforeEach(async () => {
			await goToPage(2);
			await wait(30); // the read after the tab opened
			await wait(30);
			get.mockClear();
			getTasksStatistics.mockClear();
		});

		it('shows what changed when the window gains focus, on the same page', async () => {
			tasks.unshift(task('new'));
			await focusWindow();

			expect(get).toHaveBeenCalledTimes(1);
			expect(labels()).toHaveLength(10);
			expect(labels()[0]).toBe('Task: Task 10');
			expect(element().querySelector('[aria-current="page"]').textContent).toBe('2');
			expect(getTasksStatistics).toHaveBeenCalledWith(expect.anything(), { background: true });
		});

		it('is read once when the window gains focus twice within 30 seconds', async () => {
			await focusWindow();
			await wait(10);
			await focusWindow();

			expect(get).toHaveBeenCalledTimes(1);
		});

		it('keeps the row selected, and its task for the actions', async () => {
			rows()[3].click();
			await settle();
			tasks.unshift(task('new'));
			await focusWindow();

			expect(labels()[4]).toBe('Task: Task 14');
			expect(selectedLabels()).toEqual(['Task: Task 14']);
			expect(table.selected.id).toBe('task-14');
		});

		it('keeps no row selected when none was', async () => {
			TestBed.inject(TaskSelectorStore).update({ selected: tasks[12] });
			await settle();
			expect(selectedLabels()).toEqual(['Task: Task 13']);
			rows()[2].click();
			await settle();
			expect(selectedLabels()).toEqual([]);

			tasks.unshift(task('new'));
			await focusWindow();

			expect(labels()[0]).toBe('Task: Task 10');
			expect(selectedLabels()).toEqual([]);
			expect(table.selected).toBeNull();
		});

		it('selects the row of the task the timer is on when it was not in the table before', async () => {
			const created = task('new');
			TestBed.inject(TaskSelectorStore).update({ selected: created });
			tasks.splice(10, 0, created);
			await focusWindow();

			expect(selectedLabels()).toEqual(['Task: Task new']);
			expect(table.selected.id).toBe('task-new');
		});

		it('keeps the focus on the row the keyboard is on', async () => {
			rows()[1].focus();
			tasks.unshift(task('new'));
			await focusWindow();

			expect(focused().getAttribute('aria-label')).toBe('Task: Task 12');
			expect(focused().getAttribute('tabindex')).toBe('0');
		});

		it('is shown with the focus in a row too, as a click on a title leaves it, and keeps it on the same control', async () => {
			rows()[1].querySelector<HTMLElement>('[aria-haspopup="dialog"]').focus();
			tasks.unshift(task('new'));
			await focusWindow();

			expect(labels()[0]).toBe('Task: Task 10');
			expect(focused().getAttribute('aria-label')).toBe('Show details: Task 12');
		});

		it('keeps the rows, and says nothing, when a read fails', async () => {
			const before = rows();
			tasks.unshift(task('new'));
			get.mockReturnValueOnce(throwError(() => new Error('Request failed')));
			await focusWindow();
			expect(get).toHaveBeenCalledTimes(1);
			expect(rows()).toEqual(before);

			await wait(30);
			getTasksStatistics.mockRejectedValueOnce(new Error('No statistics'));
			await focusWindow();
			expect(get).toHaveBeenCalledTimes(2);
			expect(rows()).toEqual(before);
			expect(element().querySelector('nb-spinner')).toBeNull();
		});

		it('reads nothing offline', async () => {
			store.isOffline = true;
			await focusWindow();

			expect(get).not.toHaveBeenCalled();
		});

		it('drops an answer for another organization', async () => {
			tasks.unshift(task('new'));
			getTasksStatistics.mockImplementationOnce(async () => {
				store.organizationId = 'organization-2';
				return [];
			});
			await focusWindow();

			expect(labels()[0]).toBe('Task: Task 11');
		});

		it('leaves the rows alone while the estimate is edited in one', async () => {
			element().querySelector<HTMLElement>('gauzy-task-estimate [role="button"]').click();
			fixture.detectChanges();
			const input = focused();
			expect(input.getAttribute('aria-label')).toBe('Hours, first digit');

			tasks.unshift(task('new'));
			await focusWindow();

			expect(focused()).toBe(input);
			expect(labels()[0]).toBe('Task: Task 11');
		});

		it('leaves the rows alone while the menu of a status is open', async () => {
			rows()[0].focus();
			for (let control = 1; control <= 3; control++) {
				press('ArrowRight');
			}
			press('Enter');
			expect(focused().getAttribute('role')).toBe('menu');
			expect(rows()[0].querySelector('[aria-expanded="true"]')).not.toBeNull();

			tasks.unshift(task('new'));
			await focusWindow();
			expect(labels()[0]).toBe('Task: Task 11');
		});

		it('is read no more once the tab is closed', async () => {
			await focusWindow();
			await focusWindow();
			fixture.destroy();
			window.dispatchEvent(new FocusEvent('focus'));
			await wait(60);

			expect(get).toHaveBeenCalledTimes(1);
		});
	});

	it('is read again 30 seconds after the tab opened: it may have opened with what the cache kept', async () => {
		get.mockClear();
		tasks.unshift(task('new'));
		await wait(30);

		expect(get).toHaveBeenCalledTimes(1);
		expect(labels()[0]).toBe('Task: Task new');
	});

	it('follows the rows of a search as it did those before: the row of the task the timer is on is selected', async () => {
		TestBed.inject(TaskSelectorStore).update({ selected: tasks[1] });
		TestBed.inject(SearchTermStore).update({ value: 'Task' });
		fixture.detectChanges();
		await settle();
		expect(selectedLabels()).toEqual(['Task: Task 2']);

		await wait(30); // the read after the tab opened
		await wait(30);
		tasks.unshift(task('new'));
		await focusWindow();
		expect(labels()[0]).toBe('Task: Task new');
		expect(selectedLabels()).toEqual(['Task: Task 2']);
	});

	describe('with the keyboard', () => {
		it('has one row in the tab order: the first, the one selected, then the one visited last', async () => {
			const inTabOrder = () => rows().filter((row) => row.tabIndex === 0);
			expect(inTabOrder()).toEqual([rows()[0]]);

			TestBed.inject(TaskSelectorStore).update({ selected: tasks[4] });
			await settle();
			expect(inTabOrder()).toEqual([rows()[4]]);

			rows()[4].focus();
			press('ArrowDown');
			expect(inTabOrder()).toEqual([rows()[5]]);
		});

		it('moves through the rows with the arrow keys, Home and End', () => {
			const at = () => rows().indexOf(focused());
			rows()[0].focus();

			expect(press('ArrowDown').defaultPrevented).toBe(true);
			expect(at()).toBe(1);
			press('ArrowUp');
			expect(at()).toBe(0);
			press('ArrowUp');
			expect(at()).toBe(0);
			press('End');
			expect(at()).toBe(9);
			press('ArrowDown');
			expect(at()).toBe(9);
			press('Home');
			expect(at()).toBe(0);
		});

		it('leaves other keys, and those pressed with a modifier, to the app', () => {
			rows()[0].focus();

			expect(press('a').defaultPrevented).toBe(false);
			expect(press('Tab').defaultPrevented).toBe(false);
			expect(press('ArrowDown', { altKey: true }).defaultPrevented).toBe(false);
			expect(focused()).toBe(rows()[0]);
		});

		it('does with Enter what a click on the row does', async () => {
			const handle = jest.spyOn(fixture.componentInstance, 'handleRowSelection');
			const invoke = TestBed.inject(ElectronService).ipcRenderer.invoke as jest.Mock;
			rows()[2].click();
			await settle();
			const byClick = [selectedLabels(), table.selected, handle.mock.calls.length, invoke.mock.calls.at(-1)];
			rows()[2].click();
			await settle();
			expect(table.selected).toBeNull();
			handle.mockClear();

			rows()[2].focus();
			press('Enter');
			await settle();
			const byEnter = [selectedLabels(), table.selected, handle.mock.calls.length, invoke.mock.calls.at(-1)];
			expect(byEnter).toEqual(byClick);
			expect(selectedLabels()).toEqual(['Task: Task 3']);

			// As a second click does, Enter pressed again unselects; a key held down is pressed once
			press('Enter', { repeat: true });
			expect(selectedLabels()).toEqual(['Task: Task 3']);
			press('Enter');
			expect(selectedLabels()).toEqual([]);
			expect(table.selected).toBeNull();
		});

		it("goes on to the row's controls and back, and uses one without selecting the row", () => {
			rows()[0].focus();
			press('ArrowRight');
			expect(focused().getAttribute('aria-label')).toBe('Show details: Task 1');
			press('ArrowRight');
			expect(focused().getAttribute('aria-label')).toBe('Edit estimate');
			press('ArrowRight');
			expect(focused().getAttribute('aria-label')).toBe('Status: Open');
			press('ArrowRight');
			expect(focused().getAttribute('aria-label')).toBe('Status: Open');
			press('ArrowLeft');
			expect(focused().getAttribute('aria-label')).toBe('Edit estimate');

			press('Enter');
			expect(focused().getAttribute('aria-label')).toBe('Hours, first digit');
			expect(selectedLabels()).toEqual([]);

			// The digits keep their keys, and Escape leaves the estimate as it was
			expect(press('ArrowUp').defaultPrevented).toBe(false);
			press('Escape');
			expect(focused()).toBe(rows()[0]);
			expect(element().querySelector('gauzy-task-estimate-input')).toBeNull();
		});

		it('goes to the controls the other way round in right-to-left languages', () => {
			// On the table itself: the test's DOM does not hand the direction down
			element().querySelector<HTMLElement>('angular2-smart-table').style.direction = 'rtl';
			rows()[0].focus();
			press('ArrowRight');
			expect(focused()).toBe(rows()[0]);
			press('ArrowLeft');
			expect(focused().getAttribute('aria-label')).toBe('Show details: Task 1');
			press('Escape');
			expect(focused()).toBe(rows()[0]);
		});
	});

	it('is read out: the table, its rows, the one selected, the progress and the status', async () => {
		rows()[1].click();
		await settle();

		const grid = element().querySelector('[role="grid"]');
		expect(grid.getAttribute('aria-label')).toBe('Tasks');
		expect(labels().slice(0, 2)).toEqual(['Task: Task 1', 'Task: Task 2']);
		expect(
			rows()
				.map((row) => row.getAttribute('aria-selected'))
				.slice(0, 3)
		).toEqual(['false', 'true', 'false']);

		const progress = rows()[0].querySelector('[role="progressbar"]');
		expect(progress.getAttribute('aria-label')).toBe('Progress');
		expect(progress.getAttribute('aria-valuenow')).toBe('25');

		const status = rows()[0].querySelector('gauzy-task-status [role="button"]');
		expect(status.getAttribute('aria-label')).toBe('Status: Open');
		expect(status.getAttribute('aria-haspopup')).toBe('menu');
		expect(status.getAttribute('aria-expanded')).toBe('false');
	});
});
