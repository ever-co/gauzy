import { ChangeDetectionStrategy, Component, computed, inject, Input, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbCardModule, NbDialogRef, NbInputModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { ID, IOrganizationSprintSummary } from '@gauzy/contracts';
import { fromDateInput, hoursOf, SprintPlan, toDateInput } from '../../models/sprint-plan';
import { TaskViewOption } from '../../services/task-views-options.service';

/** What the dialog answers: the sprint's values (and its project, for the very first sprint), or nothing. */
export type SprintDialogResult = (SprintPlan & { projectId?: ID | null }) | null | undefined;

/**
 * [GARD] Tasks → Sprint: a new sprint, which first completes the one running (its unfinished tasks go on to the new
 * one), or the name, days and goal of a sprint. Answers the values; the page saves them.
 */
@Component({
	selector: 'ngx-task-views-sprint-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [FormsModule, NbButtonModule, NbCardModule, NbInputModule, NbSelectModule, TranslatePipe],
	template: `
		<nb-card class="sprint-dialog" data-test="sprint-dialog">
			<nb-card-header>
				{{ (mode === 'edit' ? 'TASK_VIEWS.SPRINT.EDIT_TITLE' : 'TASK_VIEWS.SPRINT.NEW_TITLE') | translate }}
			</nb-card-header>
			<nb-card-body>
				@if (mode === 'new' && closingName) {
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
					@if (projects.length) {
						<label class="field">
							<span class="label">{{ 'TASK_VIEWS.SPRINT.PROJECT' | translate }}</span>
							<nb-select
								fullWidth
								name="project"
								[placeholder]="'TASK_VIEWS.DIALOG.CHOOSE_PROJECT' | translate"
								[selected]="projectId()"
								(selectedChange)="projectId.set($event)"
							>
								@for (project of projects; track project.id) {
									<nb-option [value]="project.id">{{ project.label }}</nb-option>
								}
							</nb-select>
						</label>
					}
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
					@if (mode === 'edit') {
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

	/** `new`: a new sprint (closing `closingName` when given); `edit`: the values of a sprint. */
	@Input() mode: 'new' | 'edit' = 'new';
	@Input() initial: SprintPlan | null = null;
	/** The sprint a new one completes, by name; none for the very first sprint. */
	@Input() closingName: string | null = null;
	@Input() summary: IOrganizationSprintSummary | null = null;
	/** The projects to keep the very first sprint in; none when the sprint's project is known. */
	@Input() projects: TaskViewOption[] = [];

	protected readonly name = signal('');
	protected readonly start = signal('');
	protected readonly end = signal('');
	protected readonly goal = signal('');
	protected readonly projectId = signal<ID | null>(null);
	protected readonly submitted = signal(false);

	protected readonly worked = computed(() => hoursOf(this.summary?.workedSeconds ?? 0));
	/** The translation key of what is missing or wrong, or null. */
	protected readonly error = computed(() => {
		const start = fromDateInput(this.start());
		const end = fromDateInput(this.end(), true);
		if (!this.name().trim()) return 'TASK_VIEWS.DIALOG.NAME_REQUIRED';
		if (!start || !end) return 'TASK_VIEWS.SPRINT.DATES_REQUIRED';
		if (end < start) return 'TASK_VIEWS.SPRINT.DATES_ORDER';
		if (this.projects.length && !this.projectId()) return 'TASK_VIEWS.DIALOG.SCOPE_REQUIRED';
		return null;
	});

	ngOnInit(): void {
		this.name.set(this.initial?.name ?? '');
		this.start.set(toDateInput(this.initial?.startDate));
		this.end.set(toDateInput(this.initial?.endDate));
		this.goal.set(this.initial?.goal ?? '');
	}

	protected submit(): void {
		this.submitted.set(true);
		if (this.error()) return;
		this.ref.close({
			name: this.name().trim(),
			startDate: fromDateInput(this.start())!,
			endDate: fromDateInput(this.end(), true)!,
			goal: this.goal().trim(),
			projectId: this.projectId()
		} satisfies SprintDialogResult);
	}

	protected cancel(): void {
		this.ref.close(null);
	}
}
