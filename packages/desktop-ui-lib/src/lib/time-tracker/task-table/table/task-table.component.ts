import { HttpClient } from '@angular/common/http';
import {
	AfterViewChecked,
	AfterViewInit,
	ChangeDetectionStrategy,
	ChangeDetectorRef,
	Component,
	ElementRef,
	inject,
	OnInit,
	ViewChild
} from '@angular/core';
import { ITask, ITaskStatus, ITaskUpdateInput, TaskStatusEnum } from '@gauzy/contracts';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { TranslateService, TranslatePipe } from '@ngx-translate/core';
import { Angular2SmartTableComponent, Cell, Angular2SmartTableModule } from 'angular2-smart-table';
import {
	BehaviorSubject,
	combineLatest,
	concatMap,
	distinctUntilChanged,
	filter,
	finalize,
	map,
	Observable,
	switchMap,
	take,
	tap
} from 'rxjs';
import { TaskTableStore } from '../+state/task-table.store';
import { API_PREFIX } from '../../../constants';
import { ElectronService } from '../../../electron/services';
import { LanguageElectronService } from '../../../language/language-electron.service';
import { ListRefresh, ListRefreshService, Store, TaskCacheService, ToastrNotificationService } from '../../../services';
import { ProjectSelectorService } from '../../../shared/features/project-selector/+state/project-selector.service';
import { TaskSelectorService } from '../../../shared/features/task-selector/+state/task-selector.service';
import { TeamSelectorService } from '../../../shared/features/team-selector/+state/team-selector.service';
import { CachedServerDataSource } from '../../../utils/smart-table/cached-server.data-source';
import { TaskDurationComponent, TaskProgressComponent } from '../../task-render';
import { TaskRenderCellComponent } from '../../task-render/task-render-cell/task-render-cell.component';
import { TaskStatusComponent } from '../../task-render/task-status/task-status.component';
import { IListReadOptions, TimeTrackerService } from '../../time-tracker.service';
import { ActionButtonStore } from '../action-button/+state/action-button.store';
import { SearchTermQuery } from '../search/+state/search-term.query';
import { SearchTermStore } from '../search/+state/search-term.store';
import { NbCardModule, NbSpinnerModule } from '@nebular/theme';
import { SearchComponent } from '../search/search.component';
import { ActionButtonComponent } from '../action-button/action-button.component';
import { PaginationComponent } from '../../pagination/pagination.component';
import { NoDataMessageComponent } from '../../no-data-message/no-data-message.component';
import { AsyncPipe } from '@angular/common';
import { TableKeyboardDirective } from './table-keyboard.directive';

@UntilDestroy({ checkProperties: true })
@Component({
    selector: 'ngx-task-table',
    templateUrl: './task-table.component.html',
    styleUrls: ['./task-table.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [NbCardModule, SearchComponent, ActionButtonComponent, NbSpinnerModule, Angular2SmartTableModule, TableKeyboardDirective, PaginationComponent, NoDataMessageComponent, AsyncPipe, TranslatePipe]
})
export class TaskTableComponent implements OnInit, AfterViewInit, AfterViewChecked {
	private _smartTable: Angular2SmartTableComponent;
	public smartTableSource: CachedServerDataSource;
	public smartTableSettings: any;
	public loading$!: Observable<boolean>;

	/** The source whose rows the table shows. A new one comes with another team, project or search. */
	private readonly shownSource$ = new BehaviorSubject<CachedServerDataSource | null>(null);
	/** The rows are read again in the background when the tab opens and when the window gains focus. */
	private readonly listRefresh = new ListRefresh(
		() => this.readAgain(),
		() => this.store.isOffline
	);
	private readonly listRefreshService = inject(ListRefreshService);
	private readonly elementRef: ElementRef<HTMLElement> = inject(ElementRef);

	@ViewChild(TableKeyboardDirective)
	private readonly keyboard: TableKeyboardDirective;

	@ViewChild('smartTable')
	public set smartTable(content: Angular2SmartTableComponent) {
		if (content) {
			this._smartTable = content;
		}
	}
	public get smartTable(): Angular2SmartTableComponent {
		return this._smartTable;
	}

	constructor(
		private readonly translateService: TranslateService,
		private readonly timeTrackerService: TimeTrackerService,
		private readonly toastrNotifier: ToastrNotificationService,
		private readonly languageElectronService: LanguageElectronService,
		private readonly electronService: ElectronService,
		private readonly taskSelectorService: TaskSelectorService,
		private readonly taskTableStore: TaskTableStore,
		private readonly httpClient: HttpClient,
		private readonly teamSelectorService: TeamSelectorService,
		private readonly projectSelectorService: ProjectSelectorService,
		private readonly actionButtonStore: ActionButtonStore,
		private readonly searchTermQuery: SearchTermQuery,
		private readonly searchTermStore: SearchTermStore,
		private readonly taskCacheService: TaskCacheService,
		private readonly store: Store,
		private readonly changeDetectorRef: ChangeDetectorRef
	) { }
	ngOnInit(): void {
		combineLatest([
			this.teamSelectorService.selected$,
			this.projectSelectorService.selected$,
			this.searchTermQuery.value$
		])
			.pipe(
				tap(() => this.setSmartTableSource()),
				untilDestroyed(this)
			)
			.subscribe();
		this.loadSmartTableSettings();
		this.setSmartTableSource();
		this.monitorLoadingState();
		this.refreshInBackground();
	}

	ngAfterViewInit(): void {
		this.languageElectronService.onLanguageChange(() => {
			this.loadSmartTableSettings();
		});
		this.onChangedSource();
		this.followTimerSelection();
	}

	ngAfterViewChecked(): void {
		// The smart table listens to its source by now, so its rows are drawn before the ones below look for them
		if (this.shownSource$.value !== this.smartTableSource) {
			this.shownSource$.next(this.smartTableSource);
		}
	}

	private monitorLoadingState(): void {
		this.loading$ = this.shownSource$.pipe(
			filter(Boolean),
			switchMap((source) => source.loading$)
		);
	}

	/** What a row is, for screen readers. */
	public readonly rowLabel = (task: ITask): string =>
		this.translateService.instant('TIMER_TRACKER.TASK_TABLE.ROW', { task: task?.title });

	public refreshTimer(): void {
		this.electronService.ipcRenderer.send('refresh-timer');
	}

	/**
	 * Keeps the row selected for the table's actions, as the row itself: it may be a task the timer's task list has not
	 * loaded. The timer's selection, which the table follows, is not changed by it. `TASK_SELECTED` is for the agent
	 * app's main process, which handles it; the desktop timer's main process has none.
	 */
	public handleRowSelection(selectionEvent): void {
		if (this.isNoRowSelected(selectionEvent)) {
			this.taskTableStore.update({ selected: null });
		} else {
			const selectedRow = selectionEvent.data;
			this.taskTableStore.update({ selected: selectedRow });
			this.handleTimerTaskSelected(selectedRow);
		}
	}

	private async handleTimerTaskSelected(task: Record<string, any>) {
		try {
			await this.electronService.ipcRenderer.invoke('TASK_SELECTED', {
				projectId: task.taskStatus?.projectId,
				taskId: task.id,
				organizationId: task.organizationId
			});
		} catch (error) {
			console.error('Failed to send TASK_SELECTED event:', error);
		}
	}

	private isNoRowSelected({ isSelected }): boolean {
		this.actionButtonStore.update({ toggle: isSelected });
		return !isSelected;
	}

	private loadSmartTableSettings(): void {
		this.smartTableSettings = {
			columns: {
				title: {
					title: this.translateService.instant('TIMER_TRACKER.TASK'),
					type: 'custom',
					renderComponent: TaskRenderCellComponent,
					width: '40%',
					componentInitFunction: (instance: TaskRenderCellComponent, cell: Cell) => {
						instance.rowData = cell.getRow().getData();
					}
				},
				duration: {
					title: this.translateService.instant('TIMESHEET.DURATION'),
					type: 'custom',
					renderComponent: TaskDurationComponent,
					componentInitFunction: (instance: TaskDurationComponent, cell: Cell) => {
						instance.rowData = cell.getRow().getData();
					}
				},
				taskProgress: {
					title: this.translateService.instant('MENU.IMPORT_EXPORT.PROGRESS'),
					type: 'custom',
					renderComponent: TaskProgressComponent,
					width: '192px',
					componentInitFunction: (instance: TaskProgressComponent, cell: Cell) => {
						instance.rowData = cell.getRow().getData();
						instance.updated.subscribe({
							next: async (estimate: number) => {
								const { tenantId, organizationId } = this.store;
								const id = instance.task.id;
								const title = instance.task.title;
								const status = instance.task.status;
								const taskUpdateInput: ITaskUpdateInput = {
									organizationId,
									tenantId,
									estimate,
									status,
									title
								};
								await this.timeTrackerService.updateTask(id, taskUpdateInput);
								this.toastrNotifier.success(this.translateService.instant('TOASTR.MESSAGE.UPDATED'));
								this.refreshTimer();
							},
							error: (err: any) => {
								console.warn(err);
							}
						});
					}
				},
				taskStatus: {
					title: this.translateService.instant('SM_TABLE.STATUS'),
					type: 'custom',
					renderComponent: TaskStatusComponent,
					componentInitFunction: (instance: TaskStatusComponent, cell: Cell) => {
						instance.rowData = cell.getRow().getData();
						instance.updated.subscribe({
							next: async (taskStatus: ITaskStatus) => {
								const { tenantId, organizationId } = this.store;
								const id = instance.task.id;
								const title = instance.task.title;
								const status = taskStatus.name as TaskStatusEnum;
								const taskUpdateInput: ITaskUpdateInput = {
									organizationId,
									tenantId,
									status,
									title,
									taskStatus
								};
								await this.timeTrackerService.updateTask(id, taskUpdateInput);
								this.toastrNotifier.success(this.translateService.instant('TOASTR.MESSAGE.UPDATED'));
								this.refreshTimer();
							},
							error: (err: any) => {
								console.warn(err);
							}
						});
					}
				}
			},
			hideSubHeader: true,
			actions: false,
			noDataMessage: this.translateService.instant('SM_TABLE.NO_DATA.TASK'),
			pager: {
				display: false,
				perPage: 10
			}
		};
	}

	private setSmartTableSource(): void {
		const { tenantId, organizationId, user } = this.store;
		const employeeId = user?.employee?.id;

		// Validate essential IDs
		if (!tenantId || !organizationId || !employeeId) {
			console.error('Missing essential data: tenantId, organizationId, or employeeId');
			return;
		}

		// Prepare request parameters for filtering
		const { selectedId: projectId } = this.projectSelectorService;
		const { selectedId: teamId } = this.teamSelectorService;
		const { value: searchTerm } = this.searchTermQuery;

		const requestFilters = {
			tenantId,
			organizationId,
			...(projectId && { projectId }),
			...(teamId && { teams: [teamId] }),
			...(searchTerm && {
				title: searchTerm
			}),
			members: { id: employeeId }
		};

		// Initialize the smart table data source
		const source = new CachedServerDataSource(
			this.httpClient,
			{
				endPoint: `${API_PREFIX}/tasks/pagination`,
				relations: [
					'members',
					'members.user',
					'project',
					'tags',
					'teams',
					'teams.members',
					'teams.members.employee',
					'teams.members.employee.user',
					'organizationSprint',
					'taskStatus',
					'taskSize',
					'taskPriority'
				],
				join: {
					alias: 'task',
					leftJoin: {
						members: 'task.members',
						user: 'members.user'
					}
				},
				order: { updatedAt: 'DESC' },
				where: requestFilters
			},
			this.taskCacheService
		);

		// Register operator to handle task responses
		source.registerOperatorFunction(concatMap((res: ITask[]) => this.mergeTaskWithStatistics(res)));

		// Assign source to the component property
		this.smartTableSource = source;
	}

	private async mergeTaskWithStatistics(tasks: ITask[]): Promise<ITask[]> {
		let rows = tasks ?? [];
		try {
			rows = await this.withStatistics(rows);
		} catch (error) {
			console.error('Error fetching task statistics:', error); // the tasks are shown without them
		}
		this.taskTableStore.update({ data: rows });
		return rows;
	}

	/** The tasks with the time tracked on them. */
	private async withStatistics(tasks: ITask[], options?: IListReadOptions): Promise<ITask[]> {
		if (!tasks.length) {
			return [];
		}

		const { organizationId, tenantId, user } = this.store;
		const employeeId = user?.employee?.id;
		const request = {
			organizationId,
			employeeId,
			tenantId,
			projectId: this.projectSelectorService.selectedId,
			organizationTeamId: this.teamSelectorService.selectedId
		};

		const taskIds = tasks.map((task) => task.id);
		const statistics = await this.timeTrackerService.getTasksStatistics({ ...request, taskIds }, options);
		return this.taskSelectorService.merge(tasks, statistics);
	}

	private onChangedSource(): void {
		this.shownSource$
			.pipe(
				filter(Boolean),
				switchMap((source) => source.onChanged()),
				tap(({ isQuiet, elements }) => {
					if (isQuiet) {
						this.keepRow(elements);
					} else {
						this.clearItem();
						this.handleRowAutoSelection();
					}
					this.changeDetectorRef.markForCheck();
				}),
				untilDestroyed(this)
			)
			.subscribe();
	}

	/** Reads the page shown again when the tab opens and when the window gains focus (`ListRefresh`). */
	private refreshInBackground(): void {
		const read$ = this.loading$.pipe(filter(Boolean), untilDestroyed(this));
		read$.subscribe(() => this.listRefresh.wasRead());
		// What the tab opens with may be what was read last, kept in the cache
		read$.pipe(take(1)).subscribe(() => this.listRefresh.request());
		this.listRefreshService.focused$
			.pipe(
				finalize(() => this.listRefresh.cancel()),
				untilDestroyed(this)
			)
			.subscribe(() => this.listRefresh.request());
	}

	private async readAgain(): Promise<void> {
		const source = this.smartTableSource;
		const { organizationId } = this.store;
		await source?.refreshQuietly(
			(tasks) => this.withStatistics(tasks, { background: true }),
			() => source === this.smartTableSource && organizationId === this.store.organizationId && !this.isInUse()
		);
	}

	/**
	 * A control of a row is being used: the estimate, the status menu, a task's details. The rows are not replaced under
	 * it; the next background read shows what changed.
	 */
	private isInUse(): boolean {
		const table = this.elementRef.nativeElement.querySelector('angular2-smart-table tbody');
		const focused = document.activeElement?.closest('td');
		return (
			!!table?.querySelector('input, [aria-expanded="true"]') ||
			!!(focused && table?.contains(focused)) ||
			!!document.querySelector('nb-dialog-container')
		);
	}

	/**
	 * The rows were read again in the background: the row selected stays so, and so does the one with the keyboard's
	 * focus. The timer's task is selected only when its row is new in the table: the user may have unselected it.
	 */
	private keepRow(tasks: ITask[]): void {
		const { selected, data } = this.taskTableStore.getValue();
		const { selectedId } = this.taskSelectorService;
		const isTimerRowNew = !!selectedId && !data.some(({ id }) => id === selectedId);
		const row = this.findRowById(selected?.id ?? (isTimerRowNew ? selectedId : null));
		if (row) {
			this.smartTable.grid.dataSet.selectRow(row);
		}
		this.taskTableStore.update({ data: tasks, selected: row?.getData() ?? null });
		this.keyboard?.keepFocus();
	}

	/**
	 * The table follows the timer: when the timer's task changes, the table selects its row, or none. The change comes
	 * from outside the table's view, so the view is marked for check and shows the highlighted row.
	 */
	private followTimerSelection(): void {
		this.taskSelectorService.selected$
			.pipe(
				map((task) => task?.id ?? null),
				distinctUntilChanged(),
				tap(() => {
					this.clearItem();
					this.handleRowAutoSelection();
					this.changeDetectorRef.markForCheck();
				}),
				untilDestroyed(this)
			)
			.subscribe();
	}

	private handleRowAutoSelection(): void {
		const { selectedId } = this.taskSelectorService;
		if (!selectedId || !this.smartTable?.grid) return;
		const row = this.findRowById(selectedId);
		if (row) {
			this.smartTable.grid.selectRow(row);
			this.taskTableStore.update({ selected: row.getData() });
		}
	}

	private findRowById(id: string): any {
		return this.smartTable.grid.getRows().find((row) => row.getData().id === id);
	}

	private clearItem(): void {
		if (this.smartTable && this.smartTable.grid) {
			this.smartTable.grid.dataSet['willSelect'] = 'indexed';
			this.smartTable.grid.dataSet.deselectAll();
		}
		// No row is selected now: the table's actions have none either, until a row is selected again
		this.taskTableStore.update({ selected: null });
	}
}
