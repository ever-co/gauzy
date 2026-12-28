import { TranslateService } from '@ngx-translate/core';
import { Store, ToastrNotificationService } from '../../services';
import { TimeTrackerService } from '../../time-tracker/time-tracker.service';
import { ClientSelectorQuery } from '../features/client-selector/+state/client-selector.query';
import { ClientSelectorStore } from '../features/client-selector/+state/client-selector.store';
import { ProjectSelectorQuery } from '../features/project-selector/+state/project-selector.query';
import { ProjectSelectorService } from '../features/project-selector/+state/project-selector.service';
import { ProjectSelectorStore } from '../features/project-selector/+state/project-selector.store';
import { TaskSelectorQuery } from '../features/task-selector/+state/task-selector.query';
import { TaskSelectorService } from '../features/task-selector/+state/task-selector.service';
import { TaskSelectorStore } from '../features/task-selector/+state/task-selector.store';
import { TeamSelectorQuery } from '../features/team-selector/+state/team-selector.query';
import { TeamSelectorStore } from '../features/team-selector/+state/team-selector.store';
import { RefreshingSelectorService } from './refreshing-selector.service';
import { SelectorQuery } from './selector.query';

type Entry = { id: string; name: string };
type Request = Record<string, any>;
type Deps = {
	timeTracker: TimeTrackerService;
	store: Store;
	toastr: ToastrNotificationService;
	projects: ProjectSelectorQuery;
};
type Selector = { service: RefreshingSelectorService<Entry>; query: SelectorQuery<Entry> };

const SECOND = 1000;
const translate = { instant: (key: string) => key } as unknown as TranslateService;

const selectors: [string, keyof TimeTrackerService, string, (deps: Deps) => Selector][] = [
	[
		'project',
		'getPaginatedProjects',
		'name',
		({ timeTracker, store, toastr }) => {
			const query = new ProjectSelectorQuery(new ProjectSelectorStore());
			const service = new ProjectSelectorService(
				query['store'] as ProjectSelectorStore,
				query,
				new ClientSelectorQuery(new ClientSelectorStore()),
				new TeamSelectorQuery(new TeamSelectorStore()),
				timeTracker,
				store,
				toastr,
				translate
			);
			return { service, query } as unknown as Selector;
		}
	],
	[
		'task',
		'getPaginatedTasks',
		'searchTerm',
		({ timeTracker, store, toastr, projects }) => {
			const query = new TaskSelectorQuery(new TaskSelectorStore());
			const service = new TaskSelectorService(
				query['store'] as TaskSelectorStore,
				query,
				projects,
				new TeamSelectorQuery(new TeamSelectorStore()),
				timeTracker,
				toastr,
				translate,
				store
			);
			return { service, query } as unknown as Selector;
		}
	]
];

describe.each(selectors)('the %s list, read again in the background', (_name, method, searchKey, build) => {
	/** What the server has, in its order. */
	let entries: Entry[];
	let store: { organizationId: string; tenantId: string; isOffline: boolean; user: object };
	let toastr: { error: jest.Mock; success: jest.Mock };
	let read: jest.Mock;
	let getTasksStatistics: jest.Mock;
	let projects: ProjectSelectorQuery;
	let service: RefreshingSelectorService<Entry>;
	let query: SelectorQuery<Entry>;

	const entry = (id: string | number): Entry => ({ id: `${id}`, name: `Entry ${id}` });
	const answer = (request: Request) => {
		const found = entries.filter(({ name }) => name.includes(request[searchKey] ?? ''));
		const first = (request['skip'] - 1) * request['take'];
		return { items: found.slice(first, first + request['take']), total: found.length };
	};

	beforeEach(async () => {
		jest.useFakeTimers();
		entries = Array.from({ length: 35 }, (_, index) => entry(index + 1));
		store = {
			organizationId: 'org-1',
			tenantId: 'tenant-1',
			isOffline: false,
			user: { employee: { id: 'emp-1' } }
		};
		toastr = { error: jest.fn(), success: jest.fn() };
		read = jest.fn(async (request: Request) => answer(request));
		getTasksStatistics = jest.fn(async () => []);
		projects = new ProjectSelectorQuery(new ProjectSelectorStore());
		({ service, query } = build({
			timeTracker: { [method]: read, getTasksStatistics } as unknown as TimeTrackerService,
			store: store as unknown as Store,
			toastr: toastr as unknown as ToastrNotificationService,
			projects
		}));
		await service.load();
		read.mockClear();
		getTasksStatistics.mockClear();
	});

	afterEach(() => jest.useRealTimers());

	const ids = () => service.getAll().map(({ id }) => id);
	const numbers = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `${from + i}`);
	const settle = () => jest.advanceTimersByTimeAsync(0);

	/** The list opens, or the window gains focus, when the list was read more than 30 seconds ago. */
	async function refresh(): Promise<void> {
		await jest.advanceTimersByTimeAsync(30 * SECOND);
		service.refreshInBackground();
		await settle();
	}

	async function loadNextPage(): Promise<void> {
		service.onScrollToEnd();
		await service.load();
	}

	it('shows what was read last at once, and what was created since once it is read', async () => {
		entries.unshift(entry('new'));
		await jest.advanceTimersByTimeAsync(30 * SECOND);
		service.refreshInBackground();
		expect(ids()).toEqual(numbers(1, 10));

		await settle();
		expect(ids()).toEqual(['new', ...numbers(1, 9)]);
		expect(query.total).toBe(36);
	});

	it('reads past the cache, and once for a list opened twice within 30 seconds', async () => {
		await refresh();
		await jest.advanceTimersByTimeAsync(10 * SECOND);
		service.refreshInBackground();
		await settle();

		expect(read).toHaveBeenCalledTimes(1);
		expect(read).toHaveBeenCalledWith(expect.objectContaining({ skip: 1, take: 10 }), { background: true });
	});

	it('shows no spinner', async () => {
		const loading: boolean[] = [];
		const subscription = query.selectLoading().subscribe((isLoading) => loading.push(isLoading));
		await refresh();

		expect(read).toHaveBeenCalledTimes(1);
		expect(loading).not.toContain(true);
		subscription.unsubscribe();
	});

	it('keeps the list and says nothing when the read fails', async () => {
		const errors: unknown[] = [];
		const subscription = query.selectError().subscribe((error) => errors.push(error));
		read.mockRejectedValueOnce(new Error('Request failed'));
		await refresh();

		expect(read).toHaveBeenCalledTimes(1);
		expect(ids()).toEqual(numbers(1, 10));
		expect(toastr.error).not.toHaveBeenCalled();
		expect(errors.some(Boolean)).toBe(false);
		subscription.unsubscribe();
	});

	it('reads nothing offline', async () => {
		store.isOffline = true;
		await refresh();

		expect(read).not.toHaveBeenCalled();
		expect(ids()).toEqual(numbers(1, 10));
	});

	it('keeps the entry selected, also when it moved out of the pages read', async () => {
		const selected = service.getAll()[9];
		service.selected = selected;
		const selections: Entry[] = [];
		const subscription = service.selected$.subscribe((value) => selections.push(value));
		entries.unshift(entry('new'));
		await refresh();

		expect(ids()).toEqual(['new', ...numbers(1, 9), '10']);
		// Selecting a project again would empty the teams and the tasks
		expect(selections).toEqual([selected]);
		subscription.unsubscribe();
	});

	it('keeps the search', async () => {
		service.resetPage();
		await service.load({ searchTerm: '3' });
		expect(ids()).toEqual(['3', '13', '23', ...numbers(30, 35)]);

		entries.unshift(entry('new'), entry('333'));
		await refresh();

		expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ [searchKey]: '3' }), { background: true });
		expect(ids()).toEqual(['333', '3', '13', '23', ...numbers(30, 35)]);
	});

	it('keeps the pages loaded, in one request', async () => {
		await loadNextPage();
		await loadNextPage();
		read.mockClear();
		entries.unshift(entry('new'));
		await refresh();

		expect(read).toHaveBeenCalledTimes(1);
		expect(read).toHaveBeenCalledWith(expect.objectContaining({ skip: 1, take: 30 }), { background: true });
		expect(ids()).toEqual(['new', ...numbers(1, 29)]);
		expect(query.page).toBe(3);
	});

	it('keeps the pages after those one request can read', async () => {
		entries = Array.from({ length: 200 }, (_, index) => entry(index + 1));
		await service.load();
		for (let page = 2; page <= 12; page++) {
			await loadNextPage();
		}
		read.mockClear();
		await refresh();

		expect(read).toHaveBeenCalledWith(expect.objectContaining({ skip: 1, take: 100 }), { background: true });
		expect(ids()).toEqual(numbers(1, 120));
	});

	it('leaves the list alone when nothing changed: what is highlighted in it stays', async () => {
		const lists: Entry[][] = [];
		const subscription = service.getAll$().subscribe((list) => lists.push(list));
		await refresh();

		expect(read).toHaveBeenCalledTimes(1);
		expect(lists).toHaveLength(1);
		subscription.unsubscribe();
	});

	it('takes away what is gone', async () => {
		entries = entries.filter(({ id }) => id !== '4');
		await refresh();

		expect(ids()).toEqual(['1', '2', '3', ...numbers(5, 11)]);
	});

	describe('an answer that comes late', () => {
		let respond: () => void;

		beforeEach(async () => {
			read.mockImplementationOnce(
				(request: Request) => new Promise((resolve) => (respond = () => resolve(answer(request))))
			);
			entries.unshift(entry('new'));
			await refresh();
		});

		it('is dropped for another organization', async () => {
			store.organizationId = 'org-2';
			respond();
			await settle();

			expect(ids()).toEqual(numbers(1, 10));
		});

		it('is dropped for a list emptied since', async () => {
			service.resetPage();
			respond();
			await settle();

			expect(ids()).toEqual([]);
		});

		it('is dropped for a list searched since', async () => {
			await service.load({ searchTerm: '35' });
			respond();
			await settle();

			expect(ids()).toEqual([...numbers(1, 10), '35']);
		});
	});

	it("goes on with a dialog's filter on the next pages, and ends it with the dialog", async () => {
		service.resetPage();
		await service.load({ organizationTeamId: 'team-1' });
		await loadNextPage();
		expect(read).toHaveBeenLastCalledWith(
			expect.objectContaining({ organizationTeamId: 'team-1', skip: 2 }),
			undefined
		);

		read.mockClear();
		service.endNarrowing();
		await jest.advanceTimersByTimeAsync(30 * SECOND);
		expect(read).toHaveBeenCalledTimes(1);
		expect(read.mock.calls[0][0].organizationTeamId).toBeFalsy();
	});

	it('is not read again when a selector without a search or filter goes away', async () => {
		service.endNarrowing();
		await jest.advanceTimersByTimeAsync(60 * SECOND);

		expect(read).not.toHaveBeenCalled();
	});
});

describe('the task list, read again in the background', () => {
	const [, , , build] = selectors[1];

	it('shows the time tracked since, and keeps the order the pages were loaded in', async () => {
		jest.useFakeTimers();
		const tasks = Array.from({ length: 20 }, (_, index) => ({ id: `${index + 1}`, title: `Task ${index + 1}` }));
		let duration = 60;
		const getTasksStatistics = jest.fn(async ({ taskIds }: { taskIds: string[] }) =>
			['12', '2'].filter((id) => taskIds.includes(id)).map((id) => ({ id, duration }))
		);
		const getPaginatedTasks = jest.fn(async ({ skip, take }: Request) => ({
			items: tasks.slice((skip - 1) * take, skip * take),
			total: tasks.length
		}));
		const { service } = build({
			timeTracker: { getPaginatedTasks, getTasksStatistics } as unknown as TimeTrackerService,
			store: {
				organizationId: 'org-1',
				tenantId: 'tenant-1',
				isOffline: false,
				user: { employee: { id: 'emp-1' } }
			} as unknown as Store,
			toastr: { error: jest.fn() } as unknown as ToastrNotificationService,
			projects: new ProjectSelectorQuery(new ProjectSelectorStore())
		});
		await service.load();
		service.onScrollToEnd();
		await service.load();
		const order = service.getAll().map(({ id }) => id);
		expect(order[0]).toBe('2');
		expect(order[10]).toBe('12');

		duration = 90;
		await jest.advanceTimersByTimeAsync(30 * SECOND);
		service.refreshInBackground();
		await jest.advanceTimersByTimeAsync(0);

		expect(service.getAll().map(({ id }) => id)).toEqual(order);
		expect(service.getAll()[0]).toMatchObject({ id: '2', duration: 90 });
		expect(getTasksStatistics).toHaveBeenLastCalledWith(expect.anything(), { background: true });
		jest.useRealTimers();
	});
});
