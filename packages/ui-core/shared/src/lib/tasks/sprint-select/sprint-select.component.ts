import { DatePipe } from '@angular/common';
import {
	ChangeDetectionStrategy,
	Component,
	computed,
	forwardRef,
	inject,
	Input,
	OnInit,
	output,
	signal,
	ViewEncapsulation
} from '@angular/core';
import { ControlValueAccessor, FormsModule, NG_VALUE_ACCESSOR } from '@angular/forms';
import { NgSelectModule } from '@ng-select/ng-select';
import { TranslatePipe } from '@ngx-translate/core';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { firstValueFrom } from 'rxjs';
import { distinctUntilChanged, filter, map } from 'rxjs/operators';
import { ID, IOrganizationSprint } from '@gauzy/contracts';
import { SprintService, Store } from '@gauzy/ui-core/core';
import { ListedSprint, openSprints, runningSprint } from './sprint-select.utils';

/** The list's own entry for a task in no sprint ("Bez sprintu"): the field answers `null` for it. */
export const NO_SPRINT = 'no-sprint';

/** An entry of the list: a sprint, or the entry for none. */
type SprintEntry = ListedSprint & { id: ID };

/**
 * [GARD] The Sprint field of a task form. Sprints belong to the organization, so the list is the organization's
 * running and upcoming sprints, read once, whatever the task's project (also with none). A new task starts in the
 * current sprint, the one whose days include today (`defaultToCurrent`); the list's "no sprint" entry saves it in
 * none. The field's value is the sprint's id, or `null`.
 */
@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ga-sprint-select',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [DatePipe, FormsModule, NgSelectModule, TranslatePipe],
	template: `
		<ng-select
			class="sprint-select"
			[items]="entries()"
			bindValue="id"
			bindLabel="name"
			[ngModel]="selected()"
			(ngModelChange)="pick($event)"
			[labelForId]="labelForId"
			[clearable]="false"
			[searchable]="true"
			[disabled]="disabled()"
			[loading]="loading()"
			appendTo="body"
			[placeholder]="'TASKS_PAGE.SELECT_SPRINT' | translate"
			[notFoundText]="'TASKS_PAGE.NO_OPEN_SPRINTS' | translate"
		>
			<ng-template ng-label-tmp let-sprint="item">
				{{ sprint.id === none ? ('TASKS_PAGE.WITHOUT_SPRINT' | translate) : sprint.name }}
			</ng-template>
			<ng-template ng-option-tmp let-sprint="item">
				@if (sprint.id === none) {
					<span class="ga-no-sprint">{{ 'TASKS_PAGE.WITHOUT_SPRINT' | translate }}</span>
				} @else {
					{{ sprint.name }}
					@if (sprint.startDate && sprint.endDate) {
						<span class="ga-sprint-dates">
							{{ sprint.startDate | date: 'dd.MM' }} – {{ sprint.endDate | date: 'dd.MM' }}
						</span>
					}
				}
			</ng-template>
		</ng-select>
	`,
	// The list opens on the page's body, outside this component: its styles are the page's, under names of their own.
	encapsulation: ViewEncapsulation.None,
	styles: [
		`
			ga-sprint-select {
				display: block;
			}
			.ga-sprint-dates,
			.ga-no-sprint {
				opacity: 0.6;
			}
			.ga-sprint-dates {
				margin-inline-start: 0.5rem;
				font-size: 0.85em;
			}
		`
	],
	providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => SprintSelectComponent), multi: true }]
})
export class SprintSelectComponent implements ControlValueAccessor, OnInit {
	private readonly store = inject(Store);
	private readonly sprintService = inject(SprintService);

	/** A new task: once the sprints are read it takes the current one, unless a sprint (or none) was picked first. */
	@Input() defaultToCurrent = false;
	/** The id of the label that names the field. */
	@Input() labelForId: string | null = null;
	/** The sprint the task is in, so it shows by name even when it has ended and is no longer offered. */
	@Input() current: ListedSprint | null | undefined = null;

	/** A sprint picked by hand in the list (`null` for none); not the value a form writes, nor the default. */
	readonly sprintPicked = output<ID | null>();

	protected readonly none = NO_SPRINT;
	/** The organization's running and upcoming sprints. */
	readonly sprints = signal<IOrganizationSprint[]>([]);
	/** Every sprint read, to name one that has ended. */
	private readonly known = signal<IOrganizationSprint[]>([]);
	readonly value = signal<ID | null>(null);
	protected readonly disabled = signal(false);
	protected readonly loading = signal(false);

	/** The list: no sprint, the open sprints, and the task's own sprint when it is none of them. */
	protected readonly entries = computed<SprintEntry[]>(() => {
		const open = this.sprints() as SprintEntry[];
		const value = this.value();
		const kept =
			value && !open.some((sprint) => sprint.id === value)
				? ((this.known().find((sprint) => sprint.id === value) as SprintEntry | undefined) ??
					(this.current?.id === value ? (this.current as SprintEntry) : ({ id: value, name: '…' } as SprintEntry)))
				: null;
		return [{ id: NO_SPRINT, name: '—' } as SprintEntry, ...open, ...(kept ? [kept] : [])];
	});
	/** What the list shows: the sprint, or its entry for none. */
	protected readonly selected = computed(() => this.value() ?? NO_SPRINT);

	/** Whether the person chose in the list, or the form gave a sprint: the default then stays out of the way. */
	private decided = false;
	private onChange: (value: ID | null) => void = () => undefined;
	private onTouched: () => void = () => undefined;

	ngOnInit(): void {
		this.store.selectedOrganization$
			.pipe(
				filter((organization) => !!organization?.id),
				map((organization) => organization.id),
				distinctUntilChanged(),
				untilDestroyed(this)
			)
			.subscribe((organizationId) => void this.load(organizationId));
	}

	/** Reads the organization's sprints, once: the list does not depend on the task's project. */
	private async load(organizationId: ID): Promise<void> {
		const tenantId = this.store.user?.tenantId;
		this.loading.set(true);
		let items: IOrganizationSprint[] = [];
		try {
			({ items = [] } = await firstValueFrom(this.sprintService.getAllSprints({ organizationId, tenantId }, [])));
		} catch {
			// The service has told the person already; the field offers no sprint, and the task is saved in none.
		}
		this.known.set(items);
		this.sprints.set(openSprints(items));
		this.loading.set(false);
		this.applyDefault();
	}

	/** A new task left as it opened goes into the current sprint. */
	private applyDefault(): void {
		if (!this.defaultToCurrent || this.decided || this.value()) return;
		const current = runningSprint(this.sprints());
		if (!current) return;
		this.decided = true;
		this.value.set(current.id);
		this.onChange(current.id);
	}

	/** The person chose a sprint, or none, in the list. */
	protected pick(id: ID | null): void {
		const value = !id || id === NO_SPRINT ? null : id;
		this.decided = true;
		this.value.set(value);
		this.onChange(value);
		this.onTouched();
		this.sprintPicked.emit(value);
	}

	writeValue(value: ID | null): void {
		// A sprint the form gives (a task being edited) is kept; an empty form leaves the default to come.
		if (value) this.decided = true;
		this.value.set(value || null);
	}

	registerOnChange(fn: (value: ID | null) => void): void {
		this.onChange = fn;
	}

	registerOnTouched(fn: () => void): void {
		this.onTouched = fn;
	}

	setDisabledState(isDisabled: boolean): void {
		this.disabled.set(isDisabled);
	}
}
