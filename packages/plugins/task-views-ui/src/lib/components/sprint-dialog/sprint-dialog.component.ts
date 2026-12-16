import { ChangeDetectionStrategy, Component, computed, inject, Input, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbCardModule, NbDialogRef, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { IOrganizationSprintSummary } from '@gauzy/contracts';
import {
	fieldsFromPlan,
	formatHours,
	fromDateInput,
	hoursOf,
	PlannedHours,
	planFromFields,
	SprintPlan,
	toDateInput
} from '../../models/sprint-plan';

/** [GARD] A person in the dialog's "Planned hours" tab: who, and the hours their tasks in the sprint take. */
export interface SprintPlanPerson {
	id: string;
	name: string;
	/** The hours of the person's tasks in the sprint (for a new sprint: the tasks that go on to it). */
	inTasks: number;
}

/**
 * What the dialog answers: the sprint's values and [GARD] the people's planned hours, or nothing. No project: a
 * sprint is the organization's. In the `plan` mode only `plannedHours` is meant.
 */
export type SprintDialogResult = (SprintPlan & { plannedHours?: PlannedHours | null }) | null | undefined;

/**
 * [GARD] Tasks → Sprint: a new sprint of the organization, which first completes the one running (its unfinished tasks
 * of every project go on to the new one), or the name, days and goal of a sprint. It asks for no project, and works
 * with no sprint yet (the first one). Answers the values; the page saves them.
 */
@Component({
	selector: 'ngx-task-views-sprint-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [FormsModule, NbButtonModule, NbCardModule, NbInputModule, TranslatePipe],
	template: `
		<nb-card class="sprint-dialog" data-test="sprint-dialog">
			<nb-card-header>
				@if (mode === 'plan') {
					{{ 'TASK_VIEWS.SPRINT.PLAN_TITLE' | translate: { name: initial?.name ?? '' } }}
				} @else {
					{{ (mode === 'edit' ? 'TASK_VIEWS.SPRINT.EDIT_TITLE' : 'TASK_VIEWS.SPRINT.NEW_TITLE') | translate }}
				}
			</nb-card-header>
			<nb-card-body>
				@if (mode === 'new' && people.length) {
					<!-- [GARD] A new sprint: its values, and the hours each person is planned to work in it. -->
					<div class="tabs" role="tablist">
						<button
							type="button"
							role="tab"
							class="tab"
							data-test="sprint-tab-general"
							[class.active]="tab() === 'general'"
							[attr.aria-selected]="tab() === 'general'"
							(click)="tab.set('general')"
						>
							{{ 'TASK_VIEWS.SPRINT.TAB_GENERAL' | translate }}
						</button>
						<button
							type="button"
							role="tab"
							class="tab"
							data-test="sprint-tab-plan"
							[class.active]="tab() === 'plan'"
							[attr.aria-selected]="tab() === 'plan'"
							(click)="tab.set('plan')"
						>
							{{ 'TASK_VIEWS.SPRINT.TAB_PLAN' | translate }}
						</button>
					</div>
				}
				@if (mode === 'new' && closingName && tab() === 'general') {
					<section class="closing" data-test="sprint-closing">
						<div class="closing-title">
							{{ 'TASK_VIEWS.SPRINT.CLOSING' | translate: { name: closingName } }}
						</div>
						<div class="stats">
							<div class="stat">
								<span class="stat-label done">{{ 'TASK_VIEWS.SPRINT.FINISHED' | translate }}</span>
								<span class="stat-value">{{ summary ? summary.finishedCount : '…' }}</span>
							</div>
							<div class="stat">
								<span class="stat-label carried">{{ 'TASK_VIEWS.SPRINT.CARRIED' | translate }}</span>
								<span class="stat-value" data-test="sprint-carried">{{
									summary ? summary.unfinishedCount : '…'
								}}</span>
							</div>
							<div class="stat">
								<span class="stat-label">{{ 'TASK_VIEWS.SPRINT.WORKED' | translate }}</span>
								<span class="stat-value">{{ summary ? worked() + ' h' : '…' }}</span>
							</div>
						</div>
						<p class="hint">{{ 'TASK_VIEWS.SPRINT.CLOSING_HINT' | translate: { name: closingName } }}</p>
					</section>
				}
				<form (ngSubmit)="submit()" id="task-views-sprint-form">
					@if (tab() === 'plan') {
						<section class="plan" data-test="sprint-plan">
							<p class="hint plan-hint">
								{{ 'TASK_VIEWS.SPRINT.PLAN_HINT' | translate: { name: mode === 'new' ? name() : (initial?.name ?? '') } }}
							</p>
							<div class="plan-row plan-head">
								<span>{{ 'TASK_VIEWS.SPRINT.PLAN_PERSON' | translate }}</span>
								<span class="num">{{ 'TASK_VIEWS.SPRINT.PLAN_IN_TASKS' | translate }}</span>
								<span class="num">{{ 'TASK_VIEWS.SPRINT.PLAN_HOURS' | translate }}</span>
							</div>
							<div class="plan-rows">
								@for (row of rows(); track row.id) {
									<div class="plan-row">
										<span class="person" [title]="row.name">{{ row.name }}</span>
										<span class="num" [class.over]="row.over">{{ row.inTasksLabel }} h</span>
										<input
											nbInput
											fieldSize="small"
											class="hours"
											inputmode="decimal"
											data-test="sprint-plan-hours"
											[name]="'plan-' + row.id"
											[attr.aria-label]="'TASK_VIEWS.SPRINT.PLAN_FOR' | translate: { name: row.name }"
											[ngModel]="fields()[row.id] ?? ''"
											(ngModelChange)="setField(row.id, $event)"
										/>
									</div>
								} @empty {
									<p class="hint">{{ 'TASK_VIEWS.SPRINT.PLAN_NOBODY' | translate }}</p>
								}
							</div>
							<div class="plan-row plan-total">
								<span>{{ 'TASK_VIEWS.SPRINT.PLAN_TOTAL' | translate }}</span>
								<span class="num">{{ totals().inTasks }} h</span>
								<span class="num">{{ totals().hours }} h</span>
							</div>
							<p class="hint">{{ 'TASK_VIEWS.SPRINT.PLAN_OVER_HINT' | translate }}</p>
						</section>
					}
					<div [hidden]="tab() !== 'general'">
					<label class="field">
						<span class="label">{{ 'TASK_VIEWS.DIALOG.NAME' | translate }}</span>
						<input
							nbInput
							fullWidth
							name="name"
							data-test="sprint-name"
							maxlength="255"
							[ngModel]="name()"
							(ngModelChange)="name.set($event)"
							required
							autofocus
						/>
					</label>
					<div class="dates">
						<label class="field">
							<span class="label">{{ 'TASK_VIEWS.SPRINT.FROM' | translate }}</span>
							<input
								nbInput
								fullWidth
								type="date"
								name="start"
								data-test="sprint-start"
								[ngModel]="start()"
								(ngModelChange)="start.set($event)"
								required
							/>
						</label>
						<label class="field">
							<span class="label">{{ 'TASK_VIEWS.SPRINT.TO' | translate }}</span>
							<input
								nbInput
								fullWidth
								type="date"
								name="end"
								data-test="sprint-end"
								[ngModel]="end()"
								(ngModelChange)="end.set($event)"
								required
							/>
						</label>
					</div>
					<label class="field">
						<span class="label">{{ 'TASK_VIEWS.SPRINT.GOAL' | translate }}</span>
						<textarea
							nbInput
							fullWidth
							rows="2"
							name="goal"
							maxlength="2000"
							[ngModel]="goal()"
							(ngModelChange)="goal.set($event)"
						></textarea>
					</label>
					</div>
					@if (submitted() && error()) {
						<p class="error" role="alert">{{ error() | translate }}</p>
					}
				</form>
			</nb-card-body>
			<nb-card-footer class="actions">
				<button nbButton status="basic" type="button" (click)="cancel()">
					{{ 'TASK_VIEWS.DIALOG.CANCEL' | translate }}
				</button>
				<button nbButton status="primary" type="submit" form="task-views-sprint-form" data-test="sprint-submit">
					@if (mode === 'plan') {
						{{ 'TASK_VIEWS.SPRINT.PLAN_SAVE' | translate }}
					} @else if (mode === 'edit') {
						{{ 'TASK_VIEWS.DIALOG.SAVE' | translate }}
					} @else if (closingName) {
						{{ 'TASK_VIEWS.SPRINT.CLOSE_AND_START' | translate: { closing: closingName, name: name() } }}
					} @else {
						{{ 'TASK_VIEWS.SPRINT.START' | translate }}
					}
				</button>
			</nb-card-footer>
		</nb-card>
	`,
	styles: [
		`
			.sprint-dialog {
				width: min(34rem, 94vw);
			}
			.closing {
				background: var(--background-basic-color-2);
				border: 1px solid var(--border-basic-color-3);
				border-radius: 0.5rem;
				padding: 0.875rem;
				margin-bottom: 1rem;
			}
			.closing-title {
				font-weight: 600;
				margin-bottom: 0.625rem;
			}
			.stats {
				display: grid;
				grid-template-columns: repeat(3, minmax(0, 1fr));
				gap: 0.5rem;
			}
			.stat {
				background: var(--background-basic-color-1);
				border: 1px solid var(--border-basic-color-3);
				border-radius: 0.375rem;
				padding: 0.5rem 0.625rem;
				display: flex;
				flex-direction: column;
			}
			.stat-label {
				font-size: 0.75rem;
				color: var(--text-hint-color);
			}
			.stat-label.done {
				color: var(--color-success-700, #2f6b48);
			}
			.stat-label.carried {
				color: var(--color-warning-800, #8a4b0f);
			}
			.stat-value {
				font-size: 1.25rem;
				font-weight: 700;
			}
			.hint {
				margin: 0.625rem 0 0;
				font-size: 0.8125rem;
				color: var(--text-hint-color);
			}
			.field {
				display: block;
				margin: 0 0 1rem;
			}
			.label {
				display: block;
				font-weight: 600;
				margin-bottom: 0.375rem;
			}
			.dates {
				display: grid;
				grid-template-columns: repeat(2, minmax(0, 1fr));
				gap: 0.75rem;
			}
			.error {
				color: var(--color-danger-default);
				margin: -0.5rem 0 0;
				font-size: 0.875rem;
			}
			.tabs {
				display: flex;
				gap: 0.25rem;
				border-bottom: 1px solid var(--border-basic-color-3);
				margin: -0.25rem 0 1rem;
			}
			.tab {
				font: inherit;
				font-weight: 600;
				background: none;
				border: 0;
				border-bottom: 2px solid transparent;
				margin-bottom: -1px;
				padding: 0.5rem 0.75rem;
				color: var(--text-hint-color);
				cursor: pointer;
			}
			.tab.active {
				color: var(--text-basic-color);
				border-bottom-color: var(--color-primary-default);
			}
			.plan {
				margin-bottom: 1rem;
			}
			.plan-hint {
				margin: 0 0 0.75rem;
			}
			.plan-rows {
				display: flex;
				flex-direction: column;
				gap: 0.375rem;
				max-height: 20rem;
				overflow-y: auto;
			}
			.plan-row {
				display: grid;
				grid-template-columns: minmax(0, 1fr) 6.5rem 6.5rem;
				gap: 0.5rem;
				align-items: center;
			}
			.plan-head {
				font-size: 0.75rem;
				color: var(--text-hint-color);
				margin-bottom: 0.375rem;
			}
			.plan-total {
				font-weight: 700;
				margin-top: 0.5rem;
				padding-top: 0.5rem;
				border-top: 1px solid var(--border-basic-color-3);
			}
			.person {
				overflow: hidden;
				text-overflow: ellipsis;
				white-space: nowrap;
			}
			.num {
				text-align: right;
			}
			.over {
				color: var(--color-danger-default);
				font-weight: 600;
			}
			.hours {
				text-align: right;
				width: 100%;
			}
			.actions {
				display: flex;
				justify-content: flex-end;
				gap: 0.5rem;
				flex-wrap: wrap;
			}
		`
	]
})
export class SprintDialogComponent implements OnInit {
	private readonly ref = inject(NbDialogRef) as NbDialogRef<SprintDialogComponent>;

	/**
	 * `new`: a new sprint (closing `closingName` when given); `edit`: the values of a sprint; [GARD] `plan`: only the
	 * people's planned hours of the sprint `initial` names.
	 */
	@Input() mode: 'new' | 'edit' | 'plan' = 'new';
	/** [GARD] The people the plan lists, with the hours of their tasks; none: no "Planned hours" tab. */
	@Input() people: SprintPlanPerson[] = [];
	/** [GARD] The planned hours the fields start from. */
	@Input() plan: PlannedHours | null = null;
	@Input() initial: SprintPlan | null = null;
	/** The sprint a new one completes, by name; none for the very first sprint. */
	@Input() closingName: string | null = null;
	@Input() summary: IOrganizationSprintSummary | null = null;

	protected readonly name = signal('');
	protected readonly start = signal('');
	protected readonly end = signal('');
	protected readonly goal = signal('');
	protected readonly submitted = signal(false);
	/** [GARD] The tab shown: the sprint's values, or the people's planned hours. */
	protected readonly tab = signal<'general' | 'plan'>('general');
	/** [GARD] The planned hours as typed, by employee id. */
	protected readonly fields = signal<Record<string, string>>({});
	/** [GARD] What the fields save, `undefined` while one is not a number of hours. */
	private readonly planned = computed(() => planFromFields(this.fields()));
	protected readonly rows = computed(() => {
		const plan = this.planned() ?? {};
		return this.people.map((person) => ({
			...person,
			inTasksLabel: formatHours(person.inTasks),
			over: person.inTasks > (plan[person.id] ?? 0) + 0.05
		}));
	});
	protected readonly totals = computed(() => ({
		inTasks: formatHours(this.people.reduce((sum, person) => sum + person.inTasks, 0)),
		hours: formatHours(Object.values(this.planned() ?? {}).reduce((sum, hours) => sum + hours, 0))
	}));

	protected readonly worked = computed(() => hoursOf(this.summary?.workedSeconds ?? 0));
	/** The translation key of what is missing or wrong, or null. */
	protected readonly error = computed(() => {
		const planError = this.planned() === undefined ? 'TASK_VIEWS.SPRINT.PLAN_INVALID' : null;
		if (this.mode === 'plan') return planError;
		const start = fromDateInput(this.start());
		const end = fromDateInput(this.end(), true);
		if (!this.name().trim()) return 'TASK_VIEWS.DIALOG.NAME_REQUIRED';
		if (!start || !end) return 'TASK_VIEWS.SPRINT.DATES_REQUIRED';
		if (end < start) return 'TASK_VIEWS.SPRINT.DATES_ORDER';
		return planError;
	});

	ngOnInit(): void {
		this.name.set(this.initial?.name ?? '');
		this.start.set(toDateInput(this.initial?.startDate));
		this.end.set(toDateInput(this.initial?.endDate));
		this.goal.set(this.initial?.goal ?? '');
		this.fields.set(fieldsFromPlan(this.plan, this.people.map((person) => person.id)));
		this.tab.set(this.mode === 'plan' ? 'plan' : 'general');
	}

	/** [GARD] One person's planned hours, as typed. */
	protected setField(id: string, value: string): void {
		this.fields.update((fields) => ({ ...fields, [id]: value ?? '' }));
	}

	protected submit(): void {
		this.submitted.set(true);
		const error = this.error();
		if (error) {
			// The tab the mistake is on.
			if (this.mode === 'new') this.tab.set(error === 'TASK_VIEWS.SPRINT.PLAN_INVALID' ? 'plan' : 'general');
			return;
		}
		if (this.mode === 'plan') {
			this.ref.close({ ...this.initial!, plannedHours: this.planned() ?? null } satisfies SprintDialogResult);
			return;
		}
		this.ref.close({
			name: this.name().trim(),
			startDate: fromDateInput(this.start())!,
			endDate: fromDateInput(this.end(), true)!,
			goal: this.goal().trim(),
			...(this.mode === 'new' && this.people.length ? { plannedHours: this.planned() ?? null } : {})
		} satisfies SprintDialogResult);
	}

	protected cancel(): void {
		this.ref.close(null);
	}
}
