import { HttpClient, HttpParams } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, Input, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
	NbButtonModule,
	NbCardModule,
	NbCheckboxModule,
	NbDialogRef,
	NbInputModule,
	NbSpinnerModule
} from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { ID, IPagination, ITask } from '@gauzy/contracts';
import { API_PREFIX } from '@gauzy/ui-core/common';
import { TASK_SELECTION_LIMIT } from '../../task-views-ui.constants';
import { TaskViewsScope } from '../../services/task-views-api.service';

/** How many tasks one search shows (the platform's page size). */
const ADD_PAGE = 100;

/** A task the dialog offers, as a row: its reference, title, project and the sprint it is in now. */
export interface SprintAddRow {
	id: ID;
	reference: string;
	title: string;
	project: string;
	sprint: string;
}

/** The task's reference as the board shows it (KRO-844), else its number alone. */
export function referenceOf(task: Pick<ITask, 'prefix' | 'number'>): string {
	if (task.number == null) return '';
	return task.prefix ? `${task.prefix}-${task.number}` : `#${task.number}`;
}

/** The tasks a search found, as rows, without those already in the sprint. */
export function addRows(tasks: readonly ITask[], sprintId: ID): SprintAddRow[] {
	return tasks
		.filter((task) => String(task.organizationSprintId ?? '') !== String(sprintId))
		.map((task) => ({
			id: task.id as ID,
			reference: referenceOf(task),
			title: task.title ?? '',
			project: task.project?.name ?? '',
			sprint: task.organizationSprint?.name ?? ''
		}));
}

/**
 * [GARD] Tasks → Sprint → „Dodaj istniejące zadania”: finds the organization's tasks of every project by their title
 * (by default only those in no sprint) and answers the ids picked, for the board to move them into its sprint.
 */
@Component({
	selector: 'ngx-task-views-sprint-add-tasks-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [FormsModule, NbButtonModule, NbCardModule, NbCheckboxModule, NbInputModule, NbSpinnerModule, TranslatePipe],
	template: `
		<nb-card class="add-dialog" data-test="sprint-add-dialog" [nbSpinner]="loading()" nbSpinnerStatus="primary">
			<nb-card-header>{{ 'TASK_VIEWS.SPRINT.ADD_TITLE' | translate: { name: sprintName } }}</nb-card-header>
			<nb-card-body>
				<form class="search" role="search" (ngSubmit)="search()">
					<input
						nbInput
						fullWidth
						size="small"
						name="term"
						data-test="sprint-add-search"
						[placeholder]="'TASK_VIEWS.SPRINT.ADD_SEARCH' | translate"
						[(ngModel)]="term"
						autocomplete="off"
					/>
					<button nbButton size="small" status="basic" type="submit">
						{{ 'TASK_VIEWS.SPRINT.ADD_FIND' | translate }}
					</button>
				</form>
				<nb-checkbox
					class="free-only"
					data-test="sprint-add-free-only"
					[checked]="freeOnly()"
					(checkedChange)="setFreeOnly($event)"
				>
					{{ 'TASK_VIEWS.SPRINT.ADD_FREE_ONLY' | translate }}
				</nb-checkbox>
				@if (failed()) {
					<p class="state">{{ 'TASK_VIEWS.SPRINT.ADD_FAILED_READ' | translate }}</p>
				} @else if (!loading() && !rows().length) {
					<p class="state">{{ 'TASK_VIEWS.SPRINT.ADD_NONE' | translate }}</p>
				} @else {
					<ul class="rows" data-test="sprint-add-rows">
						@for (row of rows(); track row.id) {
							<li>
								<nb-checkbox [checked]="isPicked(row.id)" (checkedChange)="toggle(row.id, $event)">
									<span class="ref">{{ row.reference }}</span>
									<span class="title">{{ row.title }}</span>
									@if (row.project) {
										<span class="tag">{{ row.project }}</span>
									}
									@if (row.sprint) {
										<span class="tag sprint">{{ 'TASK_VIEWS.SPRINT.ADD_IN_SPRINT' | translate: { name: row.sprint } }}</span>
									}
								</nb-checkbox>
							</li>
						}
					</ul>
					@if (total() > rows().length) {
						<p class="hint">{{ 'TASK_VIEWS.SPRINT.ADD_MORE' | translate: { shown: rows().length, total: total() } }}</p>
					}
				}
			</nb-card-body>
			<nb-card-footer class="actions">
				<span class="picked">{{ 'TASK_VIEWS.SPRINT.ADD_PICKED' | translate: { count: picked().length } }}</span>
				<button nbButton status="basic" type="button" (click)="close(null)">
					{{ 'TASK_VIEWS.DIALOG.CANCEL' | translate }}
				</button>
				<button
					nbButton
					status="primary"
					type="button"
					data-test="sprint-add-confirm"
					[disabled]="!picked().length || picked().length > limit"
					(click)="close(picked())"
				>
					{{ 'TASK_VIEWS.SPRINT.ADD_CONFIRM' | translate: { count: picked().length } }}
				</button>
			</nb-card-footer>
		</nb-card>
	`,
	styles: [
		`
			.add-dialog {
				width: min(44rem, 94vw);
				max-height: 86vh;
			}
			.search {
				display: flex;
				gap: 0.5rem;
				margin-bottom: 0.5rem;
			}
			.free-only {
				display: block;
				margin-bottom: 0.5rem;
			}
			.rows {
				list-style: none;
				margin: 0;
				padding: 0;
				max-height: 52vh;
				overflow: auto;
			}
			.rows li {
				padding: 0.2rem 0;
				border-bottom: 1px solid var(--border-basic-color-3);
			}
			.ref {
				font-weight: 600;
				margin-right: 0.5rem;
				white-space: nowrap;
			}
			.tag {
				margin-left: 0.5rem;
				padding: 0 0.4rem;
				border-radius: 0.25rem;
				font-size: 0.75rem;
				background: var(--background-basic-color-3);
				white-space: nowrap;
			}
			.tag.sprint {
				background: var(--color-warning-transparent-200, var(--background-basic-color-4));
			}
			.state,
			.hint {
				margin: 0.5rem 0 0;
				color: var(--text-hint-color);
			}
			.actions {
				display: flex;
				justify-content: flex-end;
				align-items: center;
				gap: 0.5rem;
			}
			.picked {
				margin-right: auto;
				color: var(--text-hint-color);
			}
		`
	]
})
export class SprintAddTasksDialogComponent implements OnInit {
	private readonly ref = inject(NbDialogRef) as NbDialogRef<SprintAddTasksDialogComponent>;
	private readonly http = inject(HttpClient);

	@Input() scope!: TaskViewsScope;
	@Input() sprintId!: ID;
	@Input() sprintName = '';

	protected readonly limit = TASK_SELECTION_LIMIT;
	protected term = '';
	protected readonly freeOnly = signal(true);
	protected readonly loading = signal(false);
	protected readonly failed = signal(false);
	protected readonly rows = signal<SprintAddRow[]>([]);
	protected readonly total = signal(0);
	private readonly pickedIds = signal<ID[]>([]);
	protected readonly picked = computed(() => this.pickedIds());
	private read = 0;

	ngOnInit(): void {
		void this.search();
	}

	protected setFreeOnly(value: boolean): void {
		this.freeOnly.set(value);
		void this.search();
	}

	protected isPicked(id: ID): boolean {
		return this.pickedIds().includes(id);
	}

	protected toggle(id: ID, on: boolean): void {
		this.pickedIds.update((ids) => (on ? [...new Set([...ids, id])] : ids.filter((other) => other !== id)));
	}

	/** The newest tasks of the organization whose title holds the term, open ones only (not archived). */
	protected async search(): Promise<void> {
		const read = ++this.read;
		this.loading.set(true);
		this.failed.set(false);
		try {
			let params = new HttpParams()
				.set('where[organizationId]', this.scope.organizationId)
				.set('where[isArchived]', 'false')
				.set('take', ADD_PAGE)
				.set('skip', 1)
				.set('order[createdAt]', 'DESC')
				.append('relations[]', 'project')
				.append('relations[]', 'organizationSprint');
			if (this.scope.tenantId) params = params.set('where[tenantId]', this.scope.tenantId);
			// Any value that is not an id asks the platform for the tasks in no sprint.
			if (this.freeOnly()) params = params.set('where[organizationSprintId]', 'none');
			const term = this.term.trim();
			if (term) params = params.set('where[title]', term);
			const answer = await firstValueFrom(
				this.http.get<IPagination<ITask>>(`${API_PREFIX}/tasks/pagination`, { params })
			);
			if (read !== this.read) return;
			this.rows.set(addRows(answer?.items ?? [], this.sprintId));
			this.total.set(answer?.total ?? 0);
		} catch {
			if (read === this.read) this.failed.set(true);
		} finally {
			if (read === this.read) this.loading.set(false);
		}
	}

	protected close(ids: ID[] | null): void {
		this.ref.close(ids);
	}
}
