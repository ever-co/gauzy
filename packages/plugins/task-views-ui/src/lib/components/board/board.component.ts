import { formatDate, formatNumber } from '@angular/common';
import {
	ChangeDetectionStrategy,
	Component,
	computed,
	effect,
	inject,
	input,
	LOCALE_ID,
	NgZone,
	output,
	signal,
	untracked,
	ViewEncapsulation
} from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ID, ITask, ITaskViewGroupCount } from '@gauzy/contracts';
import { dueDateShown } from '@gauzy/ui-core/common';
import { TimesheetStatisticsService } from '@gauzy/ui-core/core';
import { ReactHostDirective } from '@gauzy/ui-react';
import { BoardField, BoardMove, boardOf, BoardRecord, moveChanges } from '../../models/board';
import { isOverdue } from '../task-list/task-list.component';
import { TaskBoard, TaskBoardColumn, TaskBoardColumnInfo, TaskBoardProps } from './TaskBoard';

/** How many tasks one read of the logged time asks for. */
const WORKED_PART = 200;
/** The logged time is counted from this day on: all of it. */
const WORKED_FROM = '2000-01-01T00:00:00.000Z';

/**
 * The board layout of a saved view: its loaded tasks as cards in columns, drawn by SVAR Kanban (React, MIT) through
 * the React bridge. The columns are the view's grouping (statuses when it names none). A card dragged to another
 * column of a status, priority, size, project or sprint board emits the change for the page to send; the boards of
 * assignees, teams and labels (a task shows in each of its columns) are read only. The title of a card opens its
 * task. The board follows the view's rows as loaded.
 */
@Component({
	selector: 'ngx-task-views-board',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [ReactHostDirective, TranslatePipe],
	template: `
		<div class="board-toolbar" [class.board-toolbar--outside]="!columnsButton()">
			@if (columnsButton()) {
			<button
				type="button"
				class="board-columns-toggle"
				[class.is-filtered]="hiddenCount() > 0"
				[attr.aria-expanded]="columnsOpen()"
				aria-controls="board-columns-menu"
				(click)="columnsOpen.set(!columnsOpen())"
			>
				{{
					hiddenCount()
						? ('TASK_VIEWS.BOARD.COLUMNS_HIDDEN' | translate: { count: hiddenCount() })
						: ('TASK_VIEWS.BOARD.COLUMNS' | translate)
				}}
			</button>
			}
			@if (columnsOpen()) {
				<div
					id="board-columns-menu"
					class="board-columns-menu"
					role="group"
					[attr.aria-label]="'TASK_VIEWS.BOARD.COLUMNS_TITLE' | translate"
					(keydown.escape)="columnsOpen.set(false)"
				>
					<div class="board-columns-menu__title">{{ 'TASK_VIEWS.BOARD.COLUMNS_TITLE' | translate }}</div>
					@for (column of allColumns(); track column.id) {
						<label class="board-columns-menu__item">
							<input type="checkbox" [checked]="!isHidden(column.id)" (change)="toggleColumn(column.id)" />
							@if (column.color) {
								<span class="board-columns-menu__dot" [style.background-color]="column.color"></span>
							}
							<span class="board-columns-menu__label">{{ column.label }}</span>
							@if (column.count !== null) {
								<span class="board-columns-menu__count">{{ column.count }}</span>
							}
						</label>
					}
					@if (hiddenCount()) {
						<button type="button" class="board-columns-menu__all" (click)="showAll()">
							{{ 'TASK_VIEWS.BOARD.SHOW_ALL' | translate }}
						</button>
					}
				</div>
			}
		</div>
		@if (allColumns().length && !shownColumnCount()) {
			<p class="board-all-hidden">{{ 'TASK_VIEWS.BOARD.ALL_HIDDEN' | translate }}</p>
		}
		<div class="board" [gaReactHost]="component" [props]="props()"></div>
	`,
	styleUrl: './board.component.scss',
	// The board is drawn by React, outside Angular's scoped styles: the rules are global, each under the host's tag.
	encapsulation: ViewEncapsulation.None
})
export class BoardComponent {
	private readonly translate = inject(TranslateService);
	private readonly locale = inject(LOCALE_ID);
	private readonly zone = inject(NgZone);
	private readonly statistics = inject(TimesheetStatisticsService);

	readonly tasks = input<ITask[]>([]);
	readonly field = input<BoardField>('status');
	/** The organization's records of the field (statuses, projects, …): what the columns are named and ordered by. */
	readonly records = input<BoardRecord[]>([]);
	/** The platform's counts per column, when the tasks were counted by the board's field. */
	readonly counts = input<ITaskViewGroupCount[] | null>(null);
	readonly editable = input(false);
	/** The ids of the columns the view hides (for the board's field); their cards are not shown either. */
	readonly hidden = input<string[]>([]);
	/** [GARD] The column whose cards carry a small marker (the sprint board's "Do sprawdzenia AI"), with its words. */
	readonly marker = input<{ column: string; label: string; title: string } | null>(null);
	/**
	 * [GARD] Whether the board draws its own Columns button above the columns. The sprint boards put that button in
	 * their page header instead (calling {@link toggleColumns}) so the columns start right under it.
	 */
	readonly columnsButton = input(true);
	/**
	 * [GARD] The columns of the board, in this order, in place of the ones the field and its records make (Planowane
	 * zadania: the backlog first, then the sprints); a card of no column given is not shown.
	 */
	readonly fixedColumns = input<TaskBoardColumn[] | null>(null);
	/** [GARD] The class of a column from its id and its number of cards (a narrow empty sprint). */
	readonly columnClass = input<((columnId: string, cardCount: number) => string) | null>(null);
	/** [GARD] What each column shows above its cards. */
	readonly columnInfo = input<Record<string, TaskBoardColumnInfo> | null>(null);
	/** [GARD] Whether a person of the team strip may be dropped on a card (the person joins the task). */
	readonly personDrop = input(false);

	/** [GARD] The button of a column's info was clicked (its column's id). */
	readonly columnAction = output<string>();
	/** [GARD] A person was dropped on a card. */
	readonly personDropped = output<{ taskId: ID; personId: string }>();

	readonly opened = output<ID>();
	readonly moved = output<BoardMove>();
	/** The columns to hide after a change in the Columns menu: the page keeps them in the view. */
	readonly hiddenChange = output<string[]>();

	/** Whether the Columns menu is open. */
	readonly columnsOpen = signal(false);

	/** [GARD] Opens or closes the Columns menu, for a page that shows the Columns button itself. */
	toggleColumns(): void {
		this.columnsOpen.set(!this.columnsOpen());
	}

	protected readonly component = TaskBoard as never;
	/** The language, so the words of the board follow a change of it. */
	private readonly language = this.translate.currentLang;

	/** The time logged on each loaded task (seconds, by task id), read from the platform's timesheet statistics. */
	private readonly worked = signal<ReadonlyMap<string, number>>(new Map());
	/** The read the board waits for: an older one that answers late is dropped. */
	private workedRead = 0;

	constructor() {
		effect(() => {
			const tasks = this.tasks();
			untracked(() => this.readWorked(tasks));
		});
	}

	/** Reads the time logged on the tasks, all of it (no date range), in parts of {@link WORKED_PART} tasks. */
	private async readWorked(tasks: readonly ITask[]): Promise<void> {
		const read = ++this.workedRead;
		const first = tasks[0];
		if (!first) {
			this.worked.set(new Map());
			return;
		}
		const ids = [...new Set(tasks.map((task) => String(task.id)))];
		// A task the statistics leave out has no time logged on it.
		const worked = new Map<string, number>(ids.map((id) => [id, 0]));
		try {
			for (let start = 0; start < ids.length; start += WORKED_PART) {
				const rows = await this.statistics.getTasksStatistics({
					organizationId: first.organizationId,
					tenantId: first.tenantId,
					taskIds: ids.slice(start, start + WORKED_PART),
					startDate: WORKED_FROM,
					endDate: new Date(Date.now() + 86_400_000).toISOString(),
					defaultRange: false
				} as never);
				for (const row of rows ?? []) worked.set(String(row.id), Number(row.duration) || 0);
			}
		} catch {
			// Without the reader's right to the timesheets the cards show the estimate alone.
			worked.clear();
		}
		if (read === this.workedRead) this.worked.set(worked);
	}

	protected readonly board = computed(() => {
		this.language();
		const none = this.translate.instant('TASK_VIEWS.GROUP.NO_VALUE');
		return boardOf(this.tasks(), this.field(), this.records(), this.counts(), (key) => (key ? '' : none));
	});

	/** Every column of the board, hidden or not, as the Columns menu lists them. */
	protected readonly allColumns = computed(() =>
		this.board().columns.map((column) => ({
			...column,
			label: column.label || this.translate.instant('TASK_VIEWS.FILTER.UNKNOWN')
		}))
	);

	/** The hidden ids that name a column of this board (a hidden column no longer there does not count). */
	private readonly hiddenSet = computed(() => {
		const ids = new Set(this.board().columns.map((column) => column.id));
		return new Set(this.hidden().filter((id) => ids.has(id)));
	});

	readonly hiddenCount = computed(() => this.hiddenSet().size);
	protected readonly shownColumnCount = computed(() => this.board().columns.length - this.hiddenSet().size);

	protected isHidden(id: string): boolean {
		return this.hiddenSet().has(id);
	}

	/** Hides a shown column or shows a hidden one; the ids of columns no longer on the board are kept as they were. */
	protected toggleColumn(id: string): void {
		const hidden = new Set(this.hidden());
		if (hidden.has(id)) hidden.delete(id);
		else hidden.add(id);
		this.hiddenChange.emit([...hidden]);
	}

	protected showAll(): void {
		const onBoard = new Set(this.board().columns.map((column) => column.id));
		this.hiddenChange.emit(this.hidden().filter((id) => !onBoard.has(id)));
	}

	protected readonly props = computed<Record<string, unknown>>(() => {
		this.language();
		const board = this.board();
		const hidden = this.hiddenSet();
		const worked = this.worked();
		const field = board.field;
		const records = this.records();
		const marker = this.marker();
		const fixed = this.fixedColumns();
		const shownColumns = fixed ?? this.allColumns().filter((column) => !hidden.has(column.id));
		const shownIds = new Set(shownColumns.map((column) => column.id));
		const props: TaskBoardProps = {
			columns: shownColumns,
			cards: board.cards.filter((card) => shownIds.has(card.column)).map(({ task, ...card }) => ({
				...card,
				due: task.dueDate ? formatDate(dueDateShown(task.dueDate), 'd.MM.y', this.locale) : null,
				overdue: isOverdue(task),
				estimate: Number(task.estimate) > 0 ? Number(task.estimate) : null,
				worked: worked.get(String(task.id)) ?? null,
				marker: marker && card.column === marker.column ? { label: marker.label, title: marker.title } : null
			})),
			editable: this.editable() && board.movable,
			canDrop: (column) => !!moveChanges(field, column, records),
			onMove: (taskId, column) => {
				const changes = moveChanges(field, column, records);
				if (changes) this.zone.run(() => this.moved.emit({ taskId, field, changes }));
			},
			onOpen: (taskId) => this.zone.run(() => this.opened.emit(taskId)),
			words: {
				logged: this.translate.instant('TASK_VIEWS.BOARD.LOGGED'),
				estimate: this.translate.instant('TASK_VIEWS.BOARD.ESTIMATE')
			},
			// One decimal when not whole: `5,5 h` (in the app's locale, as the due dates).
			hours: (seconds) => `${formatNumber(Math.round((seconds / 3600) * 10) / 10, this.locale, '1.0-1')} h`,
			columnClass: this.columnClass(),
			columnInfo: this.columnInfo(),
			onColumnAction: (columnId) => this.zone.run(() => this.columnAction.emit(columnId)),
			onPersonDrop: this.personDrop()
				? (taskId, personId) => this.zone.run(() => this.personDropped.emit({ taskId, personId }))
				: null
		};
		return props as unknown as Record<string, unknown>;
	});
}
