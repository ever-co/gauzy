import { ChangeDetectorRef, SimpleChange } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Router } from '@angular/router';
import { NbDialogService } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { NEVER, Observable, of, Subject, throwError } from 'rxjs';
import { ITask } from '@gauzy/contracts';
import { Store, TasksService, TimesheetStatisticsService, ToastrService } from '@gauzy/ui-core/core';
import { ProjectBoardComponent } from './project-board.component';

const PARENT_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const ORGANIZATION = 'cccccccc-3333-4333-8333-333333333333';
const TENANT = 'dddddddd-4444-4444-8444-444444444444';

const STATUSES = [
	{ id: 'open', value: 'open', name: 'Open', order: 1, isSystem: true },
	{ id: 'done', value: 'done', name: 'Done', order: 2, isSystem: true, isDone: true }
];

const task = (id: string, status: string): ITask => ({ id, title: id, status, taskStatusId: status }) as ITask;

/**
 * A task's board (`parentId`): the task itself on it with its subtasks, as Jira's boards keep a parent with
 * its subtasks — its card marked, and first in its column.
 */
describe('ProjectBoardComponent', () => {
	let parent$: () => any;
	let http: { get: jest.Mock };

	beforeEach(() => {
		parent$ = () => of(task(PARENT_ID, 'open'));
		http = {
			get: jest.fn((url: string, options: { params: HttpParams }) => {
				if (url.endsWith('/task-statuses')) return of({ items: STATUSES });
				if (url.endsWith(`/tasks/${PARENT_ID}`)) return parent$();
				// The subtasks: read by their parent, never by the project.
				expect(options.params.get('where[parentId]')).toBe(PARENT_ID);
				return of({ items: [task('sub-1', 'open'), task('sub-2', 'done')], total: 2 });
			})
		};
	});

	/** The cards on the board, the parent's included; `total` counts the subtasks the pages read. */
	const cards = (component: ProjectBoardComponent) =>
		component.board.value.reduce((sum, column) => sum + column.cards.length, 0);

	let statistics: { getTasksStatistics: jest.Mock };
	let toastr: { danger: jest.Mock };

	const board = async (inputs: Partial<ProjectBoardComponent> = {}) => {
		statistics = { getTasksStatistics: jest.fn(async () => []) };
		toastr = { danger: jest.fn() };
		const component = new ProjectBoardComponent(
			http as unknown as HttpClient,
			{ hasAnyPermission: () => true } as unknown as Store,
			toastr as unknown as ToastrService,
			statistics as unknown as TimesheetStatisticsService,
			{ markForCheck: jest.fn() } as unknown as ChangeDetectorRef,
			{} as unknown as TasksService,
			{} as unknown as NbDialogService,
			{} as unknown as Router,
			{ instant: (key: string, params?: { count: number }) => (params ? `${key}:${params.count}` : key) } as unknown as TranslateService
		);
		Object.assign(component, { parentId: PARENT_ID, organizationId: ORGANIZATION, tenantId: TENANT, ...inputs });
		component.ngOnChanges({ parentId: new SimpleChange(undefined, PARENT_ID, true) });
		for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve));
		return component;
	};

	it('shows the task with its subtasks, its own card marked and first in its column', async () => {
		const component = await board();
		const [open, done] = component.board.value;

		expect(open.cards.map((card) => [card.id, !!card.isParent])).toEqual([
			[PARENT_ID, true],
			['sub-1', false]
		]);
		expect(done.cards.map((card) => card.id)).toEqual(['sub-2']);
		expect(cards(component)).toBe(3);
		expect(component.total).toBe(2);
		expect(component.hasParent).toBe(true);
	});

	it('keeps the subtasks when the task itself cannot be read', async () => {
		parent$ = () => throwError(() => new Error('403'));
		const component = await board();

		expect(component.board.failed).toBe(false);
		expect(cards(component)).toBe(2);
		expect(component.hasParent).toBe(false);
	});

	it('reads again when the host bumps its reload key', async () => {
		const component = await board();
		http.get.mockClear();
		component.reloadKey = 1;
		component.ngOnChanges({ reloadKey: new SimpleChange(0, 1, false) });
		await new Promise((resolve) => setTimeout(resolve));

		expect(http.get).toHaveBeenCalled();
	});

	it("keeps its columns, cards and counts on screen while the host's reload is read (#12009)", async () => {
		const component = await board();
		const shown = cards(component);
		const { totalCards, shownCards } = component;
		// The reload's reads are still on their way
		http.get.mockImplementation(() => NEVER);

		component.reloadKey = 1;
		component.ngOnChanges({ reloadKey: new SimpleChange(0, 1, false) });

		expect(component.board.loading).toBe(true);
		expect(cards(component)).toBe(shown);
		expect(shown).toBe(3);
		expect(component.totalCards).toBe(totalCards);
		expect(totalCards).toBe(3);
		expect(component.shownCards).toBe(shownCards);
	});

	it("reads no further page while the host's reload is read, then counts from its answer", async () => {
		const subtasks = (page: () => Observable<unknown>) =>
			http.get.mockImplementation((url: string) => {
				if (url.endsWith('/task-statuses')) return of({ items: STATUSES });
				if (url.endsWith(`/tasks/${PARENT_ID}`)) return parent$();
				return page();
			});
		subtasks(() => of({ items: [task('sub-1', 'open'), task('sub-2', 'done')], total: 3 }));
		const component = await board();
		expect(component.shownCards).toBe('3+');
		expect(component.totalCards).toBe(4);

		let answer: (page: unknown) => void;
		subtasks(
			() =>
				new Observable((subscriber) => {
					answer = (page) => {
						subscriber.next(page);
						subscriber.complete();
					};
				})
		);
		component.reloadKey = 1;
		component.ngOnChanges({ reloadKey: new SimpleChange(0, 1, false) });
		http.get.mockClear();

		await component.loadMore();

		expect(http.get).not.toHaveBeenCalled();
		expect(component.shownCards).toBe('3+');
		expect(component.totalCards).toBe(4);

		answer({ items: [task('sub-1', 'open')], total: 1 });
		for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve));

		expect(component.board.loading).toBe(false);
		expect(cards(component)).toBe(2);
		expect(component.totalCards).toBe(2);
		expect(component.hasMore).toBe(false);
	});

	it('CONTROL: another task starts from an empty board', async () => {
		const component = await board();
		http.get.mockImplementation(() => NEVER);

		component.parentId = 'eeeeeeee-5555-4555-8555-555555555555';
		component.ngOnChanges({ parentId: new SimpleChange(PARENT_ID, component.parentId, false) });

		expect(component.board.loading).toBe(true);
		expect(cards(component)).toBe(0);
	});

	it('narrows the cards to the filter, and a moved card stays in its new column', async () => {
		const component = await board();
		const [open, done] = component.board.value;

		expect(component.visibleCards(open)).toBe(open.cards);

		component.filter = { ...component.filter, search: 'sub' };

		expect(component.visibleCards(open).map((card) => card.id)).toEqual(['sub-1']);
		expect(component.visibleCards(done).map((card) => card.id)).toEqual(['sub-2']);
		expect(component.shownCards).toBe('2');
		expect(component.totalCards).toBe(3);

		const [moved] = done.cards.splice(0, 1);
		open.cards.push(moved);

		expect(component.visibleCards(open).map((card) => card.id)).toEqual(['sub-1', 'sub-2']);
		expect(component.visibleCards(done)).toEqual([]);
	});

	describe('the list view', () => {
		it('lists the cards the filter leaves, in the board order', async () => {
			const component = await board();

			expect(component.listCards.map((card) => card.id)).toEqual([PARENT_ID, 'sub-1', 'sub-2']);

			component.filter = { ...component.filter, search: 'sub' };

			expect(component.listCards.map((card) => card.id)).toEqual(['sub-1', 'sub-2']);
		});

		it('ticks every row on show, acts only on ticked rows on show, and never deletes the parent', async () => {
			const component = await board();

			component.selectAll(true);

			expect(component.selectedCards.map((card) => card.id)).toEqual([PARENT_ID, 'sub-1', 'sub-2']);
			expect(component.deletableSelected.map((card) => card.id)).toEqual(['sub-1', 'sub-2']);

			component.filter = { ...component.filter, search: 'sub-2' };

			expect(component.selectedCards.map((card) => card.id)).toEqual(['sub-2']);

			component.selectAll(false);

			expect(component.selectedCards).toEqual([]);
		});

		it('moves the ticked rows to a status, saves each, and tells the host once', async () => {
			const put = jest.fn(() => of({}));
			Object.assign(http, { put });
			const component = await board();
			const [open, done] = component.board.value;
			const moved = jest.fn();
			component.taskMoved.subscribe(moved);
			component.toggleSelected(open.cards.find((card) => card.id === 'sub-1'));
			component.toggleSelected(open.cards.find((card) => card.id === PARENT_ID));
			component.toggleSelected(done.cards[0]);

			await component.moveSelectedTo(done);

			// The card already done stays; the other two move.
			expect(put).toHaveBeenCalledTimes(2);
			expect(done.cards.map((card) => card.id).sort()).toEqual([PARENT_ID, 'sub-1', 'sub-2'].sort());
			expect(open.cards).toEqual([]);
			expect(moved).toHaveBeenCalledTimes(1);
		});

		it('puts rows back in their column order when their moves together fail', async () => {
			Object.assign(http, { put: jest.fn(() => throwError(() => new Error('refused'))) });
			const component = await board();
			const [open, done] = component.board.value;
			open.cards.forEach((card) => component.toggleSelected(card));

			await component.moveSelectedTo(done);

			expect(open.cards.map((card) => card.id)).toEqual([PARENT_ID, 'sub-1']);
			expect(toastr.danger).toHaveBeenCalledTimes(2);
		});

		it('puts peer rows back in the order they had when their moves together fail', async () => {
			http.get.mockImplementation((url: string) => {
				if (url.endsWith('/task-statuses')) return of({ items: STATUSES });
				if (url.endsWith(`/tasks/${PARENT_ID}`)) return parent$();
				return of({ items: [task('sub-1', 'open'), task('sub-2', 'open'), task('sub-3', 'open')], total: 3 });
			});
			Object.assign(http, { put: jest.fn(() => throwError(() => new Error('refused'))) });
			const component = await board();
			const [open, done] = component.board.value;
			component.toggleSelected(open.cards.find((card) => card.id === 'sub-1'));
			component.toggleSelected(open.cards.find((card) => card.id === 'sub-2'));

			await component.moveSelectedTo(done);

			expect(open.cards.map((card) => card.id)).toEqual([PARENT_ID, 'sub-1', 'sub-2', 'sub-3']);
			expect(done.cards).toEqual([]);
		});

		it('reports a task that was deleted, not the first one ticked', async () => {
			const component = await board();
			const deleteTask = jest
				.fn()
				.mockReturnValueOnce(throwError(() => new Error('refused')))
				.mockReturnValueOnce(of(undefined));
			Object.assign(component as any, {
				_tasksService: { deleteTask },
				_dialogService: { open: () => ({ onClose: of(true) }) }
			});
			const changed = jest.fn();
			component.taskChanged.subscribe(changed);
			component.selectAll(true);

			await component.deleteSelected();

			// The parent's own row is never deleted: sub-1 failed, sub-2 went.
			expect(deleteTask.mock.calls.map(([id]) => id)).toEqual(['sub-1', 'sub-2']);
			expect(changed).toHaveBeenCalledWith('sub-2');
		});
	});

	describe('deleting the ticked rows, counted', () => {
		it('says how many tasks go, and deletes them once however often Delete is pressed', async () => {
			const component = await board();
			const deleteTask = jest.fn(() => of(undefined));
			const close$ = new Subject<boolean>();
			const open = jest.fn(() => ({ onClose: close$ }));
			Object.assign(component as any, { _tasksService: { deleteTask }, _dialogService: { open } });
			component.selectAll(true);

			const first = component.deleteSelected();
			await component.deleteSelected(); // pressed again while the confirmation is open
			expect(open).toHaveBeenCalledTimes(1);
			expect((open.mock.calls[0] as unknown[])[1]).toEqual({ context: { recordType: 'PROJECT_VIEW.BOARD_LIST.DELETE_COUNT:2', isRecord: false } });
			expect(component.deleting).toBe(true);

			close$.next(true);
			await first;
			expect(deleteTask).toHaveBeenCalledTimes(2);
			expect(component.deleting).toBe(false);
		});

		it('deletes nothing when the confirmation is refused, and lets Delete be pressed again', async () => {
			const component = await board();
			const deleteTask = jest.fn(() => of(undefined));
			Object.assign(component as any, { _tasksService: { deleteTask }, _dialogService: { open: () => ({ onClose: of(false) }) } });
			component.selectAll(true);
			await component.deleteSelected();
			expect(deleteTask).not.toHaveBeenCalled();
			expect(component.deleting).toBe(false);
		});
	});

	describe("a card's Edit", () => {
		it('opens no editor when the board has gone to another task while the task was read', async () => {
			const component = await board();
			const [open] = component.board.value;
			let answer: (task: ITask) => void;
			const open$ = jest.fn();
			Object.assign(component as any, {
				_tasksService: { getById: () => new Promise<ITask>((resolve) => (answer = resolve)) },
				_dialogService: { open: open$ }
			});

			const editing = component.editCard(open.cards[1]);
			component.parentId = 'eeeeeeee-5555-4555-8555-555555555555';
			answer(task('sub-1', 'open'));
			await editing;

			expect(open$).not.toHaveBeenCalled();
		});

		it('opens no editor once the board is gone', async () => {
			const component = await board();
			const [open] = component.board.value;
			let answer: (task: ITask) => void;
			const open$ = jest.fn();
			Object.assign(component as any, {
				_tasksService: { getById: () => new Promise<ITask>((resolve) => (answer = resolve)) },
				_dialogService: { open: open$ }
			});

			const editing = component.editCard(open.cards[1]);
			component.ngOnDestroy();
			answer(task('sub-1', 'open'));
			await editing;

			expect(open$).not.toHaveBeenCalled();
		});
	});

	describe('dropping a card', () => {
		let put: jest.Mock;

		/**
		 * The screen under the pointer: the column with this id, its header unless `cards`, or nothing of the board. Its
		 * list shows the cards of `shown`, each 40px tall from the top.
		 */
		const pointerOver = (columnId: string | null, { cards = false, shown = [] as string[] } = {}) => {
			const column = document.createElement('section');
			if (columnId) column.dataset['columnId'] = columnId;
			const list = column.appendChild(document.createElement('ul'));
			list.className = 'board-cards';
			shown.forEach((id, index) => {
				const item = list.appendChild(document.createElement('li'));
				item.dataset['cardId'] = id;
				item.getBoundingClientRect = () => ({ top: index * 40, height: 40 }) as DOMRect;
			});
			const element = cards ? list : column;
			(document as any).elementFromPoint = jest.fn(() => (columnId ? element : null));
		};

		const release = (component: ProjectBoardComponent, overrides: Record<string, unknown>) =>
			component.drop({
				isPointerOverContainer: true,
				currentIndex: 0,
				dropPoint: { x: 1, y: 1 },
				...overrides
			} as any);

		const ids = (column: { cards: { id: string }[] }) => column.cards.map((card) => card.id);

		beforeEach(() => {
			put = jest.fn(() => of({}));
			Object.assign(http, { put });
		});

		afterEach(() => {
			delete (document as any).elementFromPoint;
		});

		it('takes a card let go over the header of a column, which is no part of the drop list', async () => {
			const component = await board();
			const [open, done] = component.board.value;
			pointerOver('done');

			await release(component, {
				previousContainer: { data: open },
				container: { data: open },
				item: { data: open.cards[1] },
				isPointerOverContainer: false
			});

			expect(ids(open)).toEqual([PARENT_ID]);
			expect(ids(done)).toEqual(['sub-1', 'sub-2']);
			expect(put).toHaveBeenCalledWith(
				expect.stringContaining('/tasks/sub-1/status'),
				expect.objectContaining({ status: 'done', taskStatusId: 'done' })
			);
		});

		it('puts a card at the top of a column let go over its header, after passing through its cards', async () => {
			const component = await board();
			const [open, done] = component.board.value;
			pointerOver('done');

			// The list took the card on the way to its header, and keeps the last index it had there.
			await release(component, {
				previousContainer: { data: open },
				container: { data: done },
				item: { data: open.cards[1] },
				isPointerOverContainer: false,
				currentIndex: 1
			});

			expect(ids(done)).toEqual(['sub-1', 'sub-2']);
		});

		it("keeps a card where it was let go among a list's cards, when the drag's own flag is out of date", async () => {
			const component = await board();
			const [open, done] = component.board.value;
			pointerOver('done', { cards: true });

			// The list was measured when the drag began; a scrolled page leaves that behind.
			await release(component, {
				previousContainer: { data: open },
				container: { data: done },
				item: { data: open.cards[1] },
				isPointerOverContainer: false,
				currentIndex: 1
			});

			expect(ids(done)).toEqual(['sub-2', 'sub-1']);
		});

		it('puts a card before the card it was let go over, not where it entered the list', async () => {
			const component = await board();
			const [open, done] = component.board.value;
			// The upper half of `sub-2`, the first card shown; the drag's own index stays past it, where the card entered.
			pointerOver('done', { cards: true, shown: ['sub-2'] });

			await release(component, {
				previousContainer: { data: open },
				container: { data: done },
				item: { data: open.cards[1] },
				currentIndex: 1,
				dropPoint: { x: 1, y: 10 }
			});

			expect(ids(done)).toEqual(['sub-1', 'sub-2']);
		});

		it('puts a card after the card whose lower half it was let go over', async () => {
			const component = await board();
			const [open, done] = component.board.value;
			pointerOver('done', { cards: true, shown: ['sub-2'] });

			await release(component, {
				previousContainer: { data: open },
				container: { data: done },
				item: { data: open.cards[1] },
				currentIndex: 0,
				dropPoint: { x: 1, y: 30 }
			});

			expect(ids(done)).toEqual(['sub-2', 'sub-1']);
		});

		it('saves the column let go over, not the last one the card passed through', async () => {
			const component = await board();
			const [open, done] = component.board.value;
			pointerOver('open');

			await release(component, {
				previousContainer: { data: done },
				container: { data: done },
				item: { data: done.cards[0] },
				isPointerOverContainer: false
			});

			expect(ids(open)).toContain('sub-2');
			expect(put).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ status: 'open' }));
		});

		it('leaves a card let go outside every column where it was', async () => {
			const component = await board();
			const [open, done] = component.board.value;
			pointerOver(null);

			await release(component, {
				previousContainer: { data: open },
				container: { data: done },
				item: { data: open.cards[1] },
				isPointerOverContainer: false
			});

			expect(ids(open)).toEqual([PARENT_ID, 'sub-1']);
			expect(put).not.toHaveBeenCalled();
		});

		it('leaves a card let go on its own column where it was: a task has no stored place in it', async () => {
			const component = await board();
			const [open] = component.board.value;
			pointerOver('open');

			await release(component, {
				previousContainer: { data: open },
				container: { data: open },
				item: { data: open.cards[1] },
				currentIndex: 0
			});

			expect(ids(open)).toEqual([PARENT_ID, 'sub-1']);
			expect(put).not.toHaveBeenCalled();
		});

		it('puts a dropped card where it was let go among the cards on show, with others hidden by the filter', async () => {
			const component = await board();
			const [open, done] = component.board.value;

			// The parent's card is hidden, and stays in the column: the drop after `sub-1` is index 1 among those on show.
			component.filter = { ...component.filter, search: 'sub' };
			await release(component, {
				previousContainer: { data: done },
				container: { data: open },
				item: { data: done.cards[0] },
				currentIndex: 1,
				dropPoint: undefined
			});

			expect(ids(open)).toEqual([PARENT_ID, 'sub-1', 'sub-2']);
			expect(put).toHaveBeenCalledTimes(1);
		});

		it("keeps the parent's card first, as a reload will", async () => {
			const component = await board();
			const [open, done] = component.board.value;
			pointerOver('open');

			await release(component, {
				previousContainer: { data: done },
				container: { data: open },
				item: { data: done.cards[0] },
				currentIndex: 0
			});

			expect(ids(open)).toEqual([PARENT_ID, 'sub-2', 'sub-1']);
		});

		it('puts the card back when the save fails, and says so', async () => {
			const component = await board();
			const [open, done] = component.board.value;
			const error = new Error('refused');
			put.mockReturnValue(throwError(() => error));
			pointerOver('done');

			await release(component, {
				previousContainer: { data: open },
				container: { data: open },
				item: { data: open.cards[1] },
				isPointerOverContainer: false
			});

			expect(ids(open)).toEqual([PARENT_ID, 'sub-1']);
			expect(ids(done)).toEqual(['sub-2']);
			expect(open.cards[1].saving).toBe(false);
			expect(toastr.danger).toHaveBeenCalledWith(error);
		});

		it("puts the card back and says so when the save fails while the host's reload of the board is read", async () => {
			const component = await board();
			const [open, done] = component.board.value;
			const error = new Error('refused');
			let refuse: () => void;
			put.mockReturnValue(new Observable((subscriber) => (refuse = () => subscriber.error(error))));
			pointerOver('done');

			const dropped = release(component, {
				previousContainer: { data: open },
				container: { data: open },
				item: { data: open.cards[1] },
				isPointerOverContainer: false
			});
			// The host reads the board again while the save is on its way: the card stays on screen
			http.get.mockImplementation(() => NEVER);
			component.reloadKey = 1;
			component.ngOnChanges({ reloadKey: new SimpleChange(0, 1, false) });
			refuse();
			await dropped;

			expect(ids(open)).toEqual([PARENT_ID, 'sub-1']);
			expect(ids(done)).toEqual(['sub-2']);
			expect(toastr.danger).toHaveBeenCalledWith(error);
		});

		it("reads the host's reload once a move under way is saved, not before", async () => {
			const component = await board();
			const [open] = component.board.value;
			let saved: () => void;
			put.mockReturnValue(
				new Observable((subscriber) => {
					saved = () => {
						subscriber.next({});
						subscriber.complete();
					};
				})
			);
			pointerOver('done');
			const dropped = release(component, {
				previousContainer: { data: open },
				container: { data: open },
				item: { data: open.cards[1] },
				isPointerOverContainer: false
			});

			http.get.mockClear();
			component.reloadKey = 1;
			component.ngOnChanges({ reloadKey: new SimpleChange(0, 1, false) });
			for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve));
			expect(http.get).not.toHaveBeenCalled();

			saved();
			await dropped;
			for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve));
			expect(http.get).toHaveBeenCalled();
			expect(component.board.loading).toBe(false);
		});

		it("reads the host's reload again when a card is dropped while it is read", async () => {
			const component = await board();
			const [open] = component.board.value;
			const answers: (() => void)[] = [];
			const subtasks = [
				// Read before the drop was saved, then after
				{ items: [task('sub-1', 'open'), task('sub-2', 'done')], total: 2 },
				{ items: [task('sub-1', 'done'), task('sub-2', 'done')], total: 2 }
			];
			http.get.mockImplementation((url: string) => {
				if (url.endsWith('/task-statuses')) return of({ items: STATUSES });
				if (url.endsWith(`/tasks/${PARENT_ID}`)) return parent$();
				const page = subtasks.shift();
				return new Observable((subscriber) => {
					answers.push(() => {
						subscriber.next(page);
						subscriber.complete();
					});
				});
			});
			component.reloadKey = 1;
			component.ngOnChanges({ reloadKey: new SimpleChange(0, 1, false) });

			pointerOver('done');
			await release(component, {
				previousContainer: { data: open },
				container: { data: open },
				item: { data: open.cards[1] },
				isPointerOverContainer: false
			});
			answers[0]();
			for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve));
			// The old answer is not shown: the card stays where it was dropped
			expect(ids(component.board.value[0])).toEqual([PARENT_ID]);

			answers[1]();
			for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve));
			expect(component.board.loading).toBe(false);
			expect(ids(component.board.value[0])).toEqual([PARENT_ID]);
			expect(ids(component.board.value[1])).toEqual(expect.arrayContaining(['sub-1', 'sub-2']));
		});

		it('marks the column that will take the card, not its own, and clears the mark when the drag ends', async () => {
			const component = await board();
			const [open] = component.board.value;
			const moved = { pointerPosition: { x: 1, y: 1 }, source: { data: open.cards[1] } } as any;

			pointerOver('done');
			component.onDragMoved(moved);
			expect(component.dropColumnId).toBe('done');

			pointerOver('open');
			component.onDragMoved(moved);
			expect(component.dropColumnId).toBeNull();

			pointerOver('done');
			component.onDragMoved(moved);
			component.onDragEnded();
			expect(component.dropColumnId).toBeNull();
		});
	});

	it('reads what only the filter needs, and offers what the cards carry, on a filterable board only', async () => {
		http.get.mockImplementation((url: string) => {
			if (url.endsWith('/task-statuses')) return of({ items: STATUSES });
			if (url.endsWith(`/tasks/${PARENT_ID}`)) return parent$();
			return of({
				items: [
					{
						...task('sub-1', 'open'),
						issueType: 'bug',
						tags: [{ id: 'tag-1', name: 'Backend', color: '#000' }]
					}
				],
				total: 1
			});
		});
		const relations = () =>
			http.get.mock.calls
				.filter(([url]) => url.endsWith('/tasks'))
				.flatMap(([, options]) => options.params.getAll('relations[4]') || []);

		const plain = await board();

		expect(relations()).toEqual([]);
		expect(plain.filterOptions.labels).toEqual([]);

		http.get.mockClear();
		const component = await board({ filterable: true });

		expect(relations()).toEqual(['taskType']);
		expect(component.filterOptions.types).toEqual([{ id: 'bug', name: 'Bug' }]);
		expect(component.filterOptions.labels).toEqual([{ id: 'tag-1', name: 'Backend' }]);
		expect(component.filterOptions.unassigned).toBe(true);
	});

	it('reads the time of a task outside any project for its cards, a page at a time', async () => {
		http.get.mockImplementation((url: string, options: { params: HttpParams }) => {
			if (url.endsWith('/task-statuses')) return of({ items: STATUSES });
			if (url.endsWith(`/tasks/${PARENT_ID}`)) return parent$();
			return options.params.get('skip') === '0'
				? of({ items: [task('sub-1', 'open'), task('sub-2', 'done')], total: 3 })
				: of({ items: [task('sub-3', 'open')], total: 3 });
		});
		const component = await board();

		expect(statistics.getTasksStatistics).toHaveBeenCalledTimes(1);
		expect(statistics.getTasksStatistics.mock.calls[0][0].taskIds.sort()).toEqual(
			[PARENT_ID, 'sub-1', 'sub-2'].sort()
		);
		expect(component.hasMore).toBe(true);

		await component.loadMore();
		await new Promise((resolve) => setTimeout(resolve));

		expect(cards(component)).toBe(4);
		expect(component.hasMore).toBe(false);
		expect(statistics.getTasksStatistics).toHaveBeenCalledTimes(2);
		expect(statistics.getTasksStatistics.mock.calls[1][0].taskIds).toEqual(['sub-3']);
	});
});
