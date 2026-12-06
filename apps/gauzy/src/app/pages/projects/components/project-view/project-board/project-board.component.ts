import {
	ChangeDetectionStrategy,
	ChangeDetectorRef,
	Component,
	ElementRef,
	EventEmitter,
	Input,
	OnChanges,
	OnDestroy,
	Output,
	QueryList,
	ViewChild,
	ViewChildren,
	type SimpleChanges
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { CdkDragDrop, CdkDragMove, DragDropModule, transferArrayItem } from '@angular/cdk/drag-drop';
import { Router, RouterModule } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { first } from 'rxjs/operators';
import {
	NbButtonModule,
	NbDialogService,
	NbIconModule,
	NbPopoverDirective,
	NbPopoverModule,
	NbSpinnerModule,
	NbTooltipModule
} from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import * as moment from 'moment-timezone';
import { IPagination, ITask, ITasksStatistics, ITaskStatus, PermissionsEnum } from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import { Store, TasksService, TimesheetStatisticsService, ToastrService } from '@gauzy/ui-core/core';
import { AddTaskDialogComponent, DeleteConfirmationComponent } from '@gauzy/ui-core/shared';
import { isTaskFinished, TASK_VIEW_RELATIONS } from '../../../../tasks/components/task-view/task-view-sections';
import {
	dueInWords,
	humanize,
	IPersonChip,
	IProjectWorkedTime,
	ITaskProgress,
	Loadable,
	loaded,
	loading,
	failed,
	personOf,
	projectWorkedTimeOf,
	scopedTaskStatusesOf,
	statusGroupOf,
	taskProgressOf
} from '../project-view.utils';
import { BoardFilterBarComponent } from './board-filter-bar.component';
import { BoardMinimapComponent } from './board-minimap.component';
import {
	boardFilterOptionsOf,
	IBoardFilter,
	IBoardFilterCard,
	IBoardFilterOptions,
	isBoardFilterActive,
	matchesBoardFilter,
	NO_BOARD_FILTER,
	NO_BOARD_FILTER_OPTIONS
} from './board-filter';

/** One task as a board card. */
interface IBoardCard extends IBoardFilterCard {
	id: string;
	/** Days until the due date (negative once past), or `null` without one. */
	daysLeft: number | null;
	priorityLevel?: 'urgent' | 'high' | 'medium' | 'low';
	due: { key: string; count?: number } | null;
	overdue: boolean;
	soon: boolean;
	done: boolean;
	/** The task's estimate in seconds, or 0 without one. */
	estimate: number;
	/** Time worked against the estimate, or its share of the project's time without one; once read. */
	progress?: ITaskProgress | null;
	/** True while a move to another column is being saved. */
	saving?: boolean;
	/** The task whose subtasks the board shows: on the board too, as Jira's boards keep a parent with its subtasks. */
	isParent?: boolean;
	/** When the task was created and last changed, as the list view shows them. */
	createdAt?: Date | string;
	updatedAt?: Date | string;
}

const BOARD_RELATIONS = ['taskStatus', 'taskPriority', 'members', 'members.user'];

/** What only the filter reads: a card shows neither. */
const BOARD_FILTER_RELATIONS = ['taskType', 'tags'];

/** One board column: a status, its colour, and its cards. */
interface IBoardColumn {
	id: string;
	name: string;
	color?: string;
	group: 'todo' | 'progress' | 'blocked' | 'done';
	/** The status row behind the column; a column built from a task's bare status value has none and takes no drops. */
	statusId?: string;
	/** The status value a task moved here is saved with. */
	value?: string;
	cards: IBoardCard[];
}

const PRIORITY_LEVELS = new Set<string>(['urgent', 'high', 'medium', 'low']);

/**
 * What a card's Edit reads, as the task page's Edit does: the dialog saves the modules it was given, so a task read
 * without them would come back with none.
 */
const CARD_EDIT_RELATIONS = [...TASK_VIEW_RELATIONS, 'modules'];

/** What the task dialog answers: the task's fields, with its estimate as the days, hours and minutes typed. */
interface ITaskDialogResult extends Partial<ITask> {
	estimateDays?: number | string | null;
	estimateHours?: number | string | null;
	estimateMinutes?: number | string | null;
}

/** The seconds the task dialog's estimate fields add up to, or none when they are blank. */
const estimateOf = ({ estimateDays, estimateHours, estimateMinutes }: ITaskDialogResult): number | null =>
	(Number(estimateDays) || 0) * 24 * 60 * 60 + (Number(estimateHours) || 0) * 60 * 60 + (Number(estimateMinutes) || 0) * 60 ||
	null;

/** The board's two views: columns of cards, or one table of rows. */
export type BoardView = 'board' | 'list';

/** Where this browser remembers the view last chosen, on every board. */
const VIEW_STORAGE_KEY = 'gauzy.projectBoard.view';

/** The view last chosen in this browser; the board without one, or where storage cannot be read. */
const storedView = (): BoardView => {
	try {
		return localStorage.getItem(VIEW_STORAGE_KEY) === 'list' ? 'list' : 'board';
	} catch {
		return 'board';
	}
};

/** The tasks read at a time; the API takes at most 100. */
const BOARD_PAGE_SIZE = 50;

/** How near the end of the board the next page starts loading. */
const BOARD_END_MARGIN = '400px 0px';

/** A status value or name as columns are matched by it. */
const normalizeStatus = (value?: string): string => (value || '').trim().toLowerCase().replace(/\s+/g, '-');

/**
 * The project page's Board tab: the project's tasks as a Kanban board, one column per status in the
 * tenant's own order and colours (the project's statuses, else the organization's), each card naming
 * its key, title, priority, due date and assignees, and opening the task's page. A user who may edit
 * tasks drags a card to another column to change its status; a move that fails to save goes back.
 *
 * The tasks come a page at a time, the newest first, the next page as the board is scrolled near its end.
 * Pages run over the whole project rather than per column: a task's column can come from its status row or
 * from its bare status value, which one filter cannot ask for, and a card moved to another column leaves
 * the pages as they were.
 *
 * Given a `parentId`, the board is a task's: the task itself and its subtasks, in the columns of the task's
 * project, the task's card marked as the parent and first in its column.
 *
 * With `filterable`, filters over the columns narrow the cards. They work on the cards read so far, as the tasks
 * endpoint cannot ask for an assignee or a label: a narrowed board is short, which brings its end into reach, so
 * the remaining pages are read and filtered in turn, a whole project's included. What the host projects sits in the
 * filters' row.
 */
@Component({
	selector: 'ga-project-board',
	standalone: true,
	imports: [
		CommonModule,
		RouterModule,
		DragDropModule,
		BoardFilterBarComponent,
		BoardMinimapComponent,
		NbButtonModule,
		NbIconModule,
		NbPopoverModule,
		NbSpinnerModule,
		NbTooltipModule,
		TranslatePipe
	],
	templateUrl: './project-board.component.html',
	styleUrls: [
		'../../../../employees/view-employee/view-employee.component.scss',
		'../../project-quick-look/project-quick-look.component.scss',
		'./project-board.component.scss'
	],
	changeDetection: ChangeDetectionStrategy.OnPush
})
export class ProjectBoardComponent implements OnChanges, OnDestroy {
	@Input() projectId: string;
	@Input() organizationId: string;
	@Input() tenantId: string;
	/** The task whose subtasks the board shows, in place of the project's tasks. */
	@Input() parentId?: string;
	/** A card opens its task's own page, in place of the host's task drawer (`?task=`). */
	@Input() openTaskPage = false;
	/** What an empty board says. */
	@Input() emptyKey = 'PROJECT_QUICK_LOOK.NO_TASKS';
	/** Bumped by the host after a change it made elsewhere (its status menu, an edit): the board reads again. */
	@Input() reloadKey = 0;
	/** Shows the filters over the columns, and the map of the columns once they no longer fit. */
	@Input() filterable = false;
	/** A card's task saved with another status, so the host can bring what else shows the task up to date. */
	@Output() readonly taskMoved = new EventEmitter<string>();
	/** A card's task edited or deleted from its actions, so the host can bring what else shows the task up to date. */
	@Output() readonly taskChanged = new EventEmitter<string>();

	/** The card whose actions menu is open: the one menu template reads it. */
	public menuCard: IBoardCard | null = null;
	/** The row whose status menu is open, in the list view. */
	public statusCard: IBoardCard | null = null;
	/** Columns of cards, or a table of rows: the same cards, filtered alike. */
	public view: BoardView = storedView();
	/** The rows ticked in the list view, by task id. */
	private readonly _selected = new Set<string>();
	@ViewChildren(NbPopoverDirective) private readonly _popovers: QueryList<NbPopoverDirective>;

	public board: Loadable<IBoardColumn[]> = loading([]);
	public filter: IBoardFilter = NO_BOARD_FILTER;
	/** What the cards read so far offer to filter by. */
	public filterOptions: IBoardFilterOptions = NO_BOARD_FILTER_OPTIONS;
	/** The column under a dragged card that will not take it, marked so the user sees it before letting go. */
	public refusingColumnId: string | null = null;
	/** The column under a dragged card that will take it, marked so the user sees where it will land. */
	public dropColumnId: string | null = null;
	/** The project's tasks, read or not: the subtasks, on a task's board. */
	public total = 0;
	/** A task's board shows the task itself, so it is not empty without subtasks. */
	public hasParent = false;
	/** The next page is on its way. */
	public loadingMore = false;
	/** The next page failed: the board's end offers to read it again, rather than asking again by itself. */
	public loadMoreFailed = false;
	private _sequence = 0;
	/** The moves being saved, and how many there were: a reload must not bring back a status one of them replaces. */
	private readonly _saves = new Set<Promise<unknown>>();
	private _moves = 0;
	/** The tasks asked of the server so far, where the next page starts. */
	private _offset = 0;
	/** The tasks on the board: tasks created or deleted while paging bring rows already read into the next page. */
	private _placed = new Set<string>();
	/** The columns by status row and by status value or name, built with the columns and kept for the next pages. */
	private _columnsById = new Map<string, IBoardColumn>();
	private _columnsByKey = new Map<string, IBoardColumn>();
	/**
	 * Each task's time worked, once read; with a project, the cards of later pages take their bars from it.
	 * Without one, the time is read for the cards on the board, a page's at a time.
	 */
	private _worked: Map<string, number> | null = null;
	private _projectWorked?: IProjectWorkedTime;
	/** Settles when the drag under way ends, and is `null` without one. */
	private _dragEnd: Promise<void> | null = null;
	private _releaseDrag: (() => void) | null = null;
	private _endObserver: IntersectionObserver | null = null;
	private _end: HTMLElement | null = null;
	/** Set once the board is gone: an answer that comes after must open nothing. */
	private _destroyed = false;

	constructor(
		private readonly _http: HttpClient,
		private readonly _store: Store,
		private readonly _toastrService: ToastrService,
		private readonly _statisticsService: TimesheetStatisticsService,
		private readonly _changeDetectorRef: ChangeDetectorRef,
		private readonly _tasksService: TasksService,
		private readonly _dialogService: NbDialogService,
		private readonly _router: Router,
		private readonly _translate: TranslateService
	) {}

	/** The end of the board, there while pages remain: the next page loads once it nears the view. */
	@ViewChild('boardEnd')
	set boardEnd(end: ElementRef<HTMLElement> | undefined) {
		this._endObserver?.disconnect();
		this._endObserver = null;
		this._end = end?.nativeElement ?? null;
		if (!this._end) return;
		this._endObserver = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) this.onEndReached();
			},
			// The page scrolls in an element of the layout, not the window: the scroll margin carries the distance
			// through it. A browser without one loads the next page when the end comes into view.
			{ rootMargin: BOARD_END_MARGIN, scrollMargin: BOARD_END_MARGIN }
		);
		this._endObserver.observe(this._end);
	}

	/** Pages remain to read. */
	get hasMore(): boolean {
		return this._offset < this.total;
	}

	/** The cards the filter leaves on the board, "12+" while pages remain to read. */
	get shownCards(): string {
		const shown = (this.board.value || []).reduce((sum, column) => sum + this.visibleCards(column).length, 0);
		return `${shown}${this.hasMore ? '+' : ''}`;
	}

	/** Every card of the board: `total` leaves out the parent's own. */
	get totalCards(): number {
		return this.total + Number(this.hasParent);
	}

	/** A column's cards the filter leaves. */
	visibleCards(column: IBoardColumn): IBoardCard[] {
		if (!isBoardFilterActive(this.filter)) return column.cards;
		return column.cards.filter((card) => matchesBoardFilter(card, this.filter));
	}

	/** Moving a card writes the task, so only a user who may edit tasks can drag. */
	get canMove(): boolean {
		return this._store.hasAnyPermission(PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_TASK_EDIT);
	}

	/** Editing a card's task, from its menu: the same permission as a move. */
	get canEdit(): boolean {
		return this.canMove;
	}

	get canDelete(): boolean {
		return this._store.hasAnyPermission(PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_TASK_DELETE);
	}

	/** A card's menu opened or closed: the one menu template reads its card, and the card keeps its buttons shown. */
	onMenuState(card: IBoardCard, isShown: boolean): void {
		if (isShown) this.menuCard = card;
		else if (this.menuCard === card) this.menuCard = null;
		this._changeDetectorRef.markForCheck();
	}

	/** The column a card is in, as its menu names its status. */
	columnOf(card: IBoardCard): IBoardColumn | undefined {
		return (this.board.value || []).find((column) => column.cards.includes(card));
	}

	/** The columns a card's menu offers to move it to: those with a status of their own to save, as a drop takes. */
	get movableColumns(): IBoardColumn[] {
		return (this.board.value || []).filter((column) => !!column.statusId);
	}

	/** Moves a card from its menu to another column, at the top of it, as a card dropped on a column's header goes. */
	async moveCardTo(card: IBoardCard, target: IBoardColumn): Promise<void> {
		this.closeMenus();
		const from = this.columnOf(card);
		if (!this.canMove || !from || target === from || !target.statusId || card.saving || this.board.loading) return;
		await this.moveCard(card, from, target, this.visibleCards(target)[0]);
	}

	/** Shows the board or the list, and remembers the choice in this browser. */
	setView(view: BoardView): void {
		if (view === this.view) return;
		this.closeMenus();
		this.view = view;
		try {
			localStorage.setItem(VIEW_STORAGE_KEY, view);
		} catch {
			// Storage blocked: the view holds until the page is left.
		}
	}

	/** The list view's rows: the cards the filter leaves, column by column, in the board's order. */
	get listCards(): IBoardCard[] {
		return (this.board.value || []).flatMap((column) => this.visibleCards(column));
	}

	/** The ticked rows on show: a row the filter hides is not acted on. */
	get selectedCards(): IBoardCard[] {
		return this._selected.size ? this.listCards.filter((card) => this._selected.has(card.id)) : [];
	}

	/** The ticked rows Delete takes: not the parent's own row, whose board is its page's. */
	get deletableSelected(): IBoardCard[] {
		return this.selectedCards.filter((card) => !card.isParent && !card.saving);
	}

	isSelected(card: IBoardCard): boolean {
		return this._selected.has(card.id);
	}

	toggleSelected(card: IBoardCard): void {
		if (!this._selected.delete(card.id)) this._selected.add(card.id);
	}

	/** Ticks every row on show, or clears them all. */
	selectAll(selected: boolean): void {
		if (!selected) {
			this._selected.clear();
			return;
		}
		this.listCards.forEach((card) => this._selected.add(card.id));
	}

	/** A row's status menu opened or closed: the one menu template reads its row. */
	onStatusMenuState(card: IBoardCard, isShown: boolean): void {
		if (isShown) this.statusCard = card;
		else if (this.statusCard === card) this.statusCard = null;
		this._changeDetectorRef.markForCheck();
	}

	/** A status picked in a menu: for its card, or for the ticked rows from the selection's bar. */
	pickStatus(card: IBoardCard | null, column: IBoardColumn): void {
		void (card ? this.moveCardTo(card, column) : this.moveSelectedTo(column));
	}

	/** Moves the ticked rows to a column, each saved as a drop is; the host is told once. */
	async moveSelectedTo(target: IBoardColumn): Promise<void> {
		this.closeMenus();
		if (!this.canMove || !target.statusId || this.board.loading) return;
		const moving = this.selectedCards
			.filter((card) => !card.saving)
			.map((card) => ({ card, from: this.columnOf(card) }))
			.filter((move): move is { card: IBoardCard; from: IBoardColumn } => !!move.from && move.from !== target);
		// Each source column's order before the batch: cards put back one by one land by indexes the batch's own moves
		// shifted, so peers that fail together would come back reversed.
		const before = new Map(moving.map(({ from }) => [from, [...from.cards]]));
		const saved = await Promise.all(
			moving.map(({ card, from }) => this.moveCard(card, from, target, this.visibleCards(target)[0], false))
		);
		moving.forEach(({ from }, index) => {
			if (!saved[index] && this.board.value.includes(from)) this.restoreOrder(from, before.get(from));
		});
		const moved = moving.find((_, index) => saved[index]);
		if (moved) this.taskMoved.emit(moved.card.id);
	}

	/**
	 * Puts a column's cards back in the order they had, a card it has gained since after them, then sets the column's
	 * own order (the parent first, then overdue cards) on top.
	 */
	private restoreOrder(column: IBoardColumn, order: IBoardCard[] = []): void {
		const rank = new Map(order.map((card, index) => [card, index]));
		const place = (card: IBoardCard) => rank.get(card) ?? order.length;
		column.cards.sort((a, b) => place(a) - place(b));
		this.sortCards(column);
		this._changeDetectorRef.markForCheck();
	}

	/** Set while the ticked rows are being deleted: the bar's actions wait, and a second Delete does nothing. */
	public deleting = false;

	/**
	 * Deletes the ticked rows once confirmed, one after another; the board reads again after. The confirmation says how
	 * many tasks go, since "Select all" ticks every loaded row and a delete without the trash is for good.
	 */
	async deleteSelected(): Promise<void> {
		this.closeMenus();
		const cards = this.deletableSelected;
		if (this.deleting || !this.canDelete || !cards.length) return;
		this.deleting = true;
		this._changeDetectorRef.markForCheck();
		try {
			const recordType =
				cards.length === 1
					? this._translate.instant('PROJECT_VIEW.BOARD_LIST.DELETE_COUNT_ONE')
					: this._translate.instant('PROJECT_VIEW.BOARD_LIST.DELETE_COUNT', { count: cards.length });
			const confirmed = await firstValueFrom(
				this._dialogService.open(DeleteConfirmationComponent, { context: { recordType, isRecord: false } }).onClose.pipe(first())
			);
			if (!confirmed || this._destroyed) return;
			let deletedId: string | null = null;
			for (const card of cards) {
				try {
					await firstValueFrom(this._tasksService.deleteTask(card.id));
					this._selected.delete(card.id);
					deletedId ??= card.id;
				} catch {
					// The service has shown the error; the rest are still deleted.
				}
			}
			if (deletedId && !this._destroyed) this.cardChanged(deletedId);
		} finally {
			this.deleting = false;
			this._changeDetectorRef.markForCheck();
		}
	}

	/**
	 * Opens the task dialog on a card's task, read as the task page's Edit reads it, then saves what it answers and
	 * reads the board again. A failed read opens no dialog: one opened without the modules would unlink them all.
	 */
	async editCard(card: IBoardCard): Promise<void> {
		this.closeMenus();
		if (!this.canEdit || card.saving) return;
		// The board the edit began on: the user may have gone to another task or project while the task was read.
		const boardKey = this.boardKey;
		const { organizationId, tenantId } = this;
		let selectedTask: ITask;
		try {
			selectedTask = await this._tasksService.getById(card.id, CARD_EDIT_RELATIONS);
		} catch (error) {
			if (!this._destroyed && boardKey === this.boardKey) this._toastrService.danger(error);
			return;
		}
		if (!selectedTask?.id || this._destroyed || boardKey !== this.boardKey) return;
		const dialog = this._dialogService.open(AddTaskDialogComponent, { context: { selectedTask } });
		const data = await firstValueFrom<ITaskDialogResult | undefined>(dialog.onClose.pipe(first()));
		if (!data) return;
		try {
			await firstValueFrom(
				this._tasksService.editTask({
					...data,
					estimate: estimateOf(data),
					organizationId,
					tenantId,
					id: card.id
				} as ITask)
			);
		} catch {
			// The service has shown the error.
			return;
		}
		if (!this._destroyed && boardKey === this.boardKey) this.cardChanged(card.id);
	}

	/** Copies the address of a card's task page, to paste in a chat or a ticket. */
	async copyCardLink(card: IBoardCard): Promise<void> {
		this.closeMenus();
		const path = this._router.serializeUrl(this._router.createUrlTree(['/pages/tasks/view', card.id]));
		const { origin, pathname, hash } = window.location;
		// The app routes by the hash (`/#/pages/…`); the link keeps to it.
		const url = hash.startsWith('#/') ? `${origin}${pathname}#${path}` : `${origin}${path}`;
		try {
			await navigator.clipboard.writeText(url);
			this._toastrService.success('TASK_VIEW.LINK_COPIED');
		} catch (error) {
			this._toastrService.danger(error);
		}
	}

	/** Deletes a card's task once confirmed. The parent's card offers no delete: its board is its own page's. */
	async deleteCard(card: IBoardCard): Promise<void> {
		this.closeMenus();
		if (!this.canDelete || card.isParent || card.saving) return;
		const confirmed = await firstValueFrom(this._dialogService.open(DeleteConfirmationComponent).onClose.pipe(first()));
		if (!confirmed) return;
		try {
			await firstValueFrom(this._tasksService.deleteTask(card.id));
		} catch {
			// The service has shown the error.
			return;
		}
		this.cardChanged(card.id);
	}

	/** Only a column backed by a status row takes a card: its status is what the move saves. */
	readonly acceptsDrop = (_drag: unknown, drop: { data: IBoardColumn }): boolean => !!drop.data?.statusId;

	/** While a card is dragged, marks the column under the pointer: whether it will take the card, or will not. */
	onDragMoved(event: CdkDragMove<IBoardCard>): void {
		const column = this.columnAt(event.pointerPosition);
		const refusing = column && !column.statusId ? column.id : null;
		if (refusing !== this.refusingColumnId) this.refusingColumnId = refusing;
		const taking = column?.statusId && !column.cards.includes(event.source.data) ? column.id : null;
		if (taking !== this.dropColumnId) this.dropColumnId = taking;
	}

	/** No page lands during a drag: the drop lists measured themselves when it began. */
	onDragStarted(): void {
		this._dragEnd = new Promise((resolve) => (this._releaseDrag = resolve));
	}

	onDragEnded(): void {
		this.dropColumnId = null;
		this.endDrag();
		this.watchEnd();
	}

	/**
	 * A card dropped on another column: it moves at once and the task is saved with that column's
	 * status. If the save fails, the card goes back to where it was and an error says so. A task has no stored place
	 * in its column, so a card dropped on its own column stays where it was.
	 */
	async drop(event: CdkDragDrop<IBoardColumn, IBoardColumn, IBoardCard>): Promise<void> {
		this.refusingColumnId = null;
		this.dropColumnId = null;
		const from = event.previousContainer.data;
		const to = event.container.data;
		// Where the card was let go decides, not the last column that took it on the way: a card carried
		// through an open column and let go over one that refuses it stays put and says why.
		const released = this.columnAt(event.dropPoint);
		if (released && released !== from && !released.statusId) {
			this._toastrService.danger('PROJECT_VIEW.CANNOT_DROP', 'TOASTR.TITLE.ERROR', { column: released.name });
			return;
		}
		// The whole column takes the card, its header too: the drop list is only the cards' part of it, and a
		// short column's header is where a card is most often let go.
		const target = released ?? (event.isPointerOverContainer ? to : undefined);
		// Let go over its own column, outside any column, or on one without a status: no move.
		if (!target || target === from || !target.statusId) return;
		// The dragged card itself, at the place it has now: a move that failed while this card was dragged
		// puts its card back and shifts the others, so the index the drag started at may name another card.
		let card = event.item.data;
		const index = card ? from.cards.indexOf(card) : -1;
		if (index < 0 || card.saving) return;

		// Let go over the list that took it, the card goes before the card on show under the release point; anywhere
		// else in a column, a card carried into a list and on to its header, it goes to the top. The list is found on
		// screen, as the column is: the drag's own flag goes by where the list was measured, which a scrolled page
		// leaves behind. The drop's own index serves only without a release point: with sorting off, it stays where the
		// card entered the list.
		const overCards =
			target === to && (event.dropPoint ? this.isOverCards(event.dropPoint) : event.isPointerOverContainer);
		const visible = this.visibleCards(target);
		const next = !overCards
			? visible[0]
			: event.dropPoint
				? this.cardBelow(visible, event.dropPoint)
				: visible[event.currentIndex];
		await this.moveCard(card, from, target, next);
	}

	/**
	 * Moves a card to another column, before `next` (at the end without one), and saves its task with the column's
	 * status. If the save fails, the card goes back to where it was and an error says so. Resolves to whether it saved.
	 * `notify` false leaves telling the host to the caller: a move of many cards tells it once.
	 */
	private async moveCard(
		card: IBoardCard,
		from: IBoardColumn,
		target: IBoardColumn,
		next?: IBoardCard,
		notify = true
	): Promise<boolean> {
		const index = from.cards.indexOf(card);
		if (index < 0) return false;
		transferArrayItem(from.cards, target.cards, index, next ? target.cards.indexOf(next) : target.cards.length);
		const wasDone = card.done;
		this.setDone(card, target.group === 'done');
		// Where the column's order puts it, as a reload will: the parent's card stays first.
		this.sortCards(target);
		card.saving = true;
		// A move from a card's menu comes from the popover, outside the board's view.
		this._changeDetectorRef.markForCheck();
		// The status alone: a title or anything else read when the board loaded would undo a newer edit.
		const save = firstValueFrom(
			this._http.put<ITask>(`${API_PREFIX}/tasks/${card.id}/status`, {
				status: target.value,
				taskStatusId: target.statusId,
				organizationId: this.organizationId,
				tenantId: this.tenantId
			})
		);
		this._moves++;
		this._saves.add(save);
		try {
			await save;
			if (notify) this.taskMoved.emit(card.id);
			return true;
		} catch (error) {
			// A reload since the drop replaced the board: there is no card left to put back. A reload of the same
			// board still on its way keeps the card on screen: it goes back, and the failure is told (#12009).
			if (!this.board.value.includes(target)) return false;
			const current = target.cards.indexOf(card);
			if (current > -1) {
				transferArrayItem(target.cards, from.cards, current, Math.min(index, from.cards.length));
			}
			this.setDone(card, wasDone);
			// Cards moved together put back one by one land by indexes their own moves shifted: the column's order
			// (the parent first, then overdue cards) is set again.
			this.sortCards(from);
			this._toastrService.danger(error);
			return false;
		} finally {
			this._saves.delete(save);
			card.saving = false;
			this._changeDetectorRef.markForCheck();
		}
	}

	ngOnChanges(changes: SimpleChanges): void {
		if (
			(this.projectId || this.parentId) &&
			(changes['projectId'] || changes['parentId'] || changes['organizationId'] || changes['reloadKey'])
		) {
			// The host's reload after a change it made (a status move): the same board, read again (#12009)
			const isReload = !changes['projectId'] && !changes['parentId'] && !changes['organizationId'];
			// Another project's or task's board: what was selected on the last one is not on it.
			if (!isReload) this._selected.clear();
			void this.load(isReload);
		}
	}

	ngOnDestroy(): void {
		this._destroyed = true;
		this._endObserver?.disconnect();
	}

	/** Which board this is: another project or task, or another organization's, is another board. */
	private get boardKey(): string {
		return [this.organizationId, this.projectId, this.parentId].join('|');
	}

	/** Reads the next page onto the board. */
	async loadMore(): Promise<void> {
		// While the board is read again, the pages it shows are being replaced: the next one waits for the answer.
		if (this.loadingMore || this.board.loading || !this.hasMore) return;
		const sequence = this._sequence;
		this.loadingMore = true;
		this.loadMoreFailed = false;
		this._changeDetectorRef.markForCheck();
		try {
			const page = await this.fetchPage(this._offset);
			// A page asked for before the drag began waits for it to end.
			await this._dragEnd;
			if (sequence === this._sequence) {
				const placed = this.addPage(this.board.value, page);
				// Without a project, the time is read for the new cards on their own.
				if (!this.projectId && placed.length) {
					void this.loadProgress(
						sequence,
						placed.map((task) => task.id)
					);
				}
			}
		} catch {
			if (sequence === this._sequence) this.loadMoreFailed = true;
		} finally {
			// A reload since owns the flags, and the board.
			if (sequence === this._sequence) {
				this.loadingMore = false;
				this._changeDetectorRef.markForCheck();
				this.watchEnd();
			}
		}
	}

	/** A card's task changed from its actions: the board reads again, and the host is told. */
	private cardChanged(taskId: string): void {
		void this.load(true);
		this.taskChanged.emit(taskId);
	}

	closeMenus(): void {
		this._popovers?.forEach((popover) => popover.hide());
	}

	peopleNames(people: IPersonChip[]): string {
		return (people || []).map((person) => person.name).join(', ');
	}

	/** The board column at a point on screen, if any. The drag preview takes no pointer events, so it is never the hit. */
	private columnAt(point: { x: number; y: number }): IBoardColumn | undefined {
		const id = this.elementAt(point)?.closest<HTMLElement>('[data-column-id]')?.dataset['columnId'];
		return id ? (this.board.value || []).find((column) => column.id === id) : undefined;
	}

	/** Whether a point on screen is over a column's cards, not its header. */
	private isOverCards(point: { x: number; y: number }): boolean {
		return !!this.elementAt(point)?.closest('.board-cards');
	}

	/**
	 * The first of the cards whose middle on screen is below a point over their list, or none past the last: what a
	 * card let go there goes before. The dragged card's placeholder in the list is none of them.
	 */
	private cardBelow(cards: IBoardCard[], point: { x: number; y: number }): IBoardCard | undefined {
		const list = this.elementAt(point)?.closest('.board-cards');
		for (const element of Array.from(list?.querySelectorAll<HTMLElement>('[data-card-id]') ?? [])) {
			const card = cards.find((item) => item.id === element.dataset['cardId']);
			const { top, height } = element.getBoundingClientRect();
			if (card && point.y < top + height / 2) return card;
		}
		return undefined;
	}

	private elementAt(point: { x: number; y: number }): Element | null {
		return point ? document.elementFromPoint(point.x, point.y) : null;
	}

	private onEndReached(): void {
		if (!this.loadMoreFailed && !this._dragEnd) void this.loadMore();
	}

	private endDrag(): void {
		this._releaseDrag?.();
		this._releaseDrag = null;
		this._dragEnd = null;
	}

	/**
	 * Looks at the board's end anew. The observer speaks only when the end comes into reach, and a page too
	 * short to push it back out leaves it there: watched afresh, it reports where it now is.
	 */
	private watchEnd(): void {
		if (!this._end) return;
		this._endObserver?.unobserve(this._end);
		this._endObserver?.observe(this._end);
	}

	/**
	 * @param keepsShown The same board read again: its columns stay on screen until the new ones replace them,
	 * instead of every column going and coming back. Another project or task starts from an empty board.
	 */
	private async load(keepsShown = false): Promise<void> {
		const sequence = ++this._sequence;
		// The board is replaced, and a dragged card with it: no end of that drag will be reported.
		this.endDrag();
		const { parentId } = this;
		this.board = loading(keepsShown ? this.board.value : []);
		// The same board read again keeps its counts beside the cards it keeps, until the answer replaces both.
		if (!keepsShown) this.resetPages();
		this.loadingMore = false;
		this.loadMoreFailed = false;
		this._worked = null;
		this._projectWorked = undefined;
		// Cards dropped and still saving, meanwhile too: read before its save, a task would go back to its old column.
		while (keepsShown && this._saves.size) {
			await Promise.allSettled([...this._saves]);
			if (sequence !== this._sequence) return;
		}
		const moves = this._moves;
		try {
			const [statuses, page, parent] = await Promise.all([
				this.fetchStatuses().catch((): ITaskStatus[] => []),
				this.fetchPage(0),
				// The parent's own card; a failed read leaves the board with its subtasks only.
				parentId
					? firstValueFrom(
							this._http.get<ITask>(`${API_PREFIX}/tasks/${parentId}`, {
								params: toParams({ relations: this.relations })
							})
						).catch((): ITask | null => null)
					: Promise.resolve<ITask | null>(null)
			]);
			if (sequence !== this._sequence) return;
			// A card was dropped while the board was read: what was read may be from before its save.
			if (keepsShown && moves !== this._moves) {
				await this.load(true);
				return;
			}
			this.resetPages();
			const columns = this.toColumns(statuses);
			// The parent goes on before the pages, which read its subtasks only.
			if (parent?.id) {
				this.place(columns, [parent]);
				this._placed.add(parent.id);
				this.hasParent = true;
			}
			this.addPage(columns, page);
			this.board = loaded(columns);
			void this.loadProgress(sequence);
			// A board read again kept its end in place: watched afresh, it reports whether the next page is in reach.
			if (keepsShown) this.watchEnd();
		} catch {
			if (sequence === this._sequence) {
				this.resetPages();
				this.board = failed([]);
			}
		} finally {
			this._changeDetectorRef.markForCheck();
		}
	}

	/** The board's paging from its start: no page read, no card placed, no parent. */
	private resetPages(): void {
		this.total = 0;
		this._offset = 0;
		this._placed = new Set();
		this.hasParent = false;
	}

	private get relations(): string[] {
		return this.filterable ? [...BOARD_RELATIONS, ...BOARD_FILTER_RELATIONS] : BOARD_RELATIONS;
	}

	/**
	 * A page of the project's tasks, or of a task's subtasks given a `parentId`, from row `skip`. The id settles
	 * equal dates, so a row stays on one page.
	 */
	private fetchPage(skip: number): Promise<IPagination<ITask>> {
		const { organizationId, tenantId, projectId, parentId } = this;
		return firstValueFrom(
			this._http.get<IPagination<ITask>>(`${API_PREFIX}/tasks`, {
				params: toParams({
					where: { organizationId, tenantId, ...(parentId ? { parentId } : { projectId }) },
					relations: this.relations,
					order: { createdAt: 'DESC', id: 'ASC' },
					take: BOARD_PAGE_SIZE,
					skip
				})
			})
		);
	}

	/**
	 * Puts a page's tasks on the board. Tasks deleted since the last page moved the unread ones back by as many
	 * rows, so the next page starts that much earlier; what it reads again is already placed. An empty page with
	 * none deleted means the rest are gone: nothing more is asked. Returns the tasks it put on.
	 */
	private addPage(columns: IBoardColumn[], page: IPagination<ITask>): ITask[] {
		const items = page?.items || [];
		const total = page?.total || 0;
		const deleted = this.total - total;
		if (deleted > 0) this._offset = Math.max(0, this._offset - deleted);
		else this._offset = items.length ? this._offset + items.length : total;
		this.total = total;
		const fresh = items.filter((task) => !this._placed.has(task.id));
		this.place(columns, fresh);
		items.forEach((task) => this._placed.add(task.id));
		if (this.filterable) this.filterOptions = boardFilterOptionsOf(columns.flatMap((column) => column.cards));
		return fresh;
	}

	/**
	 * The time worked on each of the project's tasks, all time, against its estimate — or, without one,
	 * as its share of the project's time: the cards' progress bars. They come after the board, so a slow or
	 * failed read (most often a 403) never holds it up. Subtasks outside any project are read on their own,
	 * and without a project's time to share, only those with an estimate show a bar: the cards on the board, or
	 * the `ids` given (a page's new cards).
	 */
	private async loadProgress(sequence: number, ids?: string[]): Promise<void> {
		const { organizationId, tenantId, projectId } = this;
		const taskIds = ids || (this.board.value || []).flatMap((column) => column.cards.map((card) => card.id));
		if (!projectId && !taskIds.length) return;
		try {
			const rows = await this._statisticsService.getTasksStatistics({
				organizationId,
				tenantId,
				...(projectId ? { projectIds: [projectId] } : { taskIds })
			});
			if (sequence !== this._sequence) return;
			const worked = new Map((rows || []).map((row: ITasksStatistics) => [row.id, Number(row.duration) || 0]));
			if (projectId) {
				this._worked = worked;
				this._projectWorked = projectWorkedTimeOf([...worked.values()]);
			} else {
				// The rows leave out a task with no time worked: it is read all the same, at none.
				taskIds.forEach((id) => worked.has(id) || worked.set(id, 0));
				this._worked = new Map([...(this._worked || []), ...worked]);
			}
			for (const column of this.board.value || []) {
				column.cards.forEach((card) => this.setProgress(card));
			}
			this._changeDetectorRef.markForCheck();
		} catch {
			// The cards stay without bars.
		}
	}

	/** The project's own statuses, else the organization's, else the system defaults. */
	private async fetchStatuses(): Promise<ITaskStatus[]> {
		const { organizationId, tenantId, projectId } = this;
		const read = async (where: Record<string, string>) =>
			(
				await firstValueFrom(
					this._http.get<IPagination<ITaskStatus>>(`${API_PREFIX}/task-statuses`, {
						params: toParams(where)
					})
				)
			)?.items || [];
		return scopedTaskStatusesOf(read, { organizationId, tenantId, projectId });
	}

	/** The card's bar, once the time worked has been read: without a project, the time of its own task. */
	private setProgress(card: IBoardCard): void {
		if (!this._worked || (!this.projectId && !this._worked.has(card.id))) return;
		card.progress = taskProgressOf(this._worked.get(card.id) || 0, card.estimate, this._projectWorked);
	}

	/** The columns of the statuses, in their order, and the lookups a task finds its column by. */
	private toColumns(statuses: ITaskStatus[]): IBoardColumn[] {
		// One ordered list builds the columns and both lookups, so each status finds its own column.
		const ordered = [...statuses].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
		const columns: IBoardColumn[] = ordered.map((status) => ({
			id: status.id,
			name: status.name || humanize(status.value),
			color: status.color,
			group: status.isDone ? 'done' : statusGroupOf(status.value || status.name),
			statusId: status.id,
			value: status.value || status.name,
			cards: []
		}));
		this._columnsById = new Map(ordered.map((status, index) => [status.id, columns[index]]));
		this._columnsByKey = new Map<string, IBoardColumn>();
		ordered.forEach((status, index) => {
			this._columnsByKey.set(normalizeStatus(status.value), columns[index]);
			this._columnsByKey.set(normalizeStatus(status.name), columns[index]);
		});
		return columns;
	}

	/**
	 * Adds the tasks to their columns, opening one at the end for a status a task carries that is not in the
	 * list. A task finds its column by its status row, else by its status value or name.
	 */
	private place(columns: IBoardColumn[], tasks: ITask[]): void {
		const byId = this._columnsById;
		const byKey = this._columnsByKey;
		const today = moment().startOf('day');
		for (const task of tasks) {
			let column =
				(task.taskStatusId && byId.get(task.taskStatusId)) ||
				byKey.get(normalizeStatus(task.status)) ||
				byKey.get(normalizeStatus(task.taskStatus?.name));
			if (!column) {
				const key = normalizeStatus(task.status) || 'no-status';
				column = byKey.get(key);
				if (!column) {
					column = {
						id: key,
						name: humanize(task.status) || '—',
						color: task.taskStatus?.color,
						group: statusGroupOf(task.status),
						cards: []
					};
					columns.push(column);
					byKey.set(key, column);
				}
			}
			column.cards.push(this.toCard(task, today));
		}
		for (const column of columns) this.sortCards(column);
	}

	/** A column's order: the parent first, then overdue cards, the rest in the order they came. */
	private sortCards(column: IBoardColumn): void {
		column.cards.sort(
			(a, b) => Number(!!b.isParent) - Number(!!a.isParent) || Number(b.overdue) - Number(a.overdue)
		);
	}

	private toCard(task: ITask, today: moment.Moment): IBoardCard {
		const priority = (task.taskPriority?.name || task.priority || '').toLowerCase();
		let card: IBoardCard = {
			id: task.id,
			key: task.prefix && task.number ? `${task.prefix}-${task.number}` : '',
			title: task.title,
			daysLeft: task.dueDate ? moment(task.dueDate).startOf('day').diff(today, 'days') : null,
			priority: task.taskPriority?.name || humanize(task.priority) || undefined,
			priorityLevel: PRIORITY_LEVELS.has(priority) ? (priority as IBoardCard['priorityLevel']) : undefined,
			due: null,
			overdue: false,
			soon: false,
			people: (task.members || []).map((member) => personOf(member)).filter(Boolean),
			type: task.taskType?.name || humanize(task.issueType) || undefined,
			labels: (task.tags || []).map(({ id, name }) => ({ id, name })),
			done: false,
			estimate: Number(task.estimate) || 0,
			isParent: !!this.parentId && task.id === this.parentId,
			createdAt: task.createdAt,
			updatedAt: task.updatedAt
		};
		this.setDone(card, isTaskFinished(task));
		this.setProgress(card);
		return card;
	}

	/** Whether the card's task is finished, and the due-date state that follows from it. */
	private setDone(card: IBoardCard, done: boolean): void {
		const { daysLeft } = card;
		card.done = done;
		card.due = daysLeft === null ? null : dueInWords(daysLeft, done);
		card.overdue = !done && daysLeft !== null && daysLeft < 0;
		card.soon = !done && daysLeft !== null && daysLeft >= 0 && daysLeft <= 1;
	}
}
