import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs/operators';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { NbIconModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { IChatTaskUpdateInput, PermissionsEnum } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';
import { CHAT_TASK_PRIORITIES, ChatTaskStatusChoice, ChatTaskSummary, isDayOnlyDue, isTaskOverdue, taskDueMoment, taskEstimateLabel, taskStatusColor } from '../../chat-tasks';
import { CHAT_TASK_LINK } from '../../chat-ui.constants';
import { apiErrorMessage, ChatPerson } from '../../chat-ui.helpers';
import { ChatPeople } from '../../services/chat-people.service';
import { ChatTasksService } from '../../services/chat-tasks.service';
import { ChatUiService } from '../../services/chat-ui.service';
import { PersonAvatarComponent } from '../person-avatar/person-avatar.component';

/**
 * A task card in a message: the task's key, title, type, project, description, due date, estimate, size and assignees,
 * a link to the task, and — for a reader who may change
 * tasks (`ORG_TASK_EDIT`) in a conversation they can write in — its status, priority and assignees, changed in place
 * through the platform's task update (`PATCH /chat/messages/:id/tasks/:taskId`: the task page's permission and
 * activity log). The card shows the task as the platform answers it; the other members' cards read it again when the
 * message's change reaches them.
 */
/** How many assignees' faces a card shows before it counts the rest. */
const TASK_CARD_FACES = 4;
/** The longest delay a browser timer takes: a due date further off is waited for in steps. */
const MAX_TIMER_MS = 2_147_483_647;

@Component({
	selector: 'ngx-chat-task-card',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [DatePipe, RouterLink, NbIconModule, NbSelectModule, PersonAvatarComponent, TranslatePipe],
	template: `
		<div class="task-card" data-test="task-card" [class.busy]="held()">
			<a class="task-main" [routerLink]="link()" [attr.title]="'CHAT.MESSAGE.OPEN_TASK' | translate">
				<span class="task-icon"><nb-icon icon="checkmark-square-2-outline"></nb-icon></span>
				<span class="task-text">
					@if (summary(); as task) {
						<strong class="task-title">{{ task.title }}</strong>
						@if (task.key || task.issueType || task.projectName || (!canEdit() && task.priority)) {
							<span class="task-meta" data-test="task-meta">
								@if (task.key) {
									<span class="task-id">{{ task.key }}</span>
								}
								@if (task.issueType) {
									<span class="task-fact-text" [attr.title]="'CHAT.TASKS.TYPE' | translate">{{ task.issueType }}</span>
								}
								@if (task.projectName) {
									<span class="task-fact-text task-project" [attr.title]="'CHAT.TASKS.PROJECT' | translate">{{ task.projectName }}</span>
								}
								@if (task.priority && !canEdit()) {
									<span class="task-fact-text" [attr.title]="'CHAT.TASKS.PRIORITY' | translate">{{ task.priority }}</span>
								}
							</span>
						}
						@if (task.description) {
							<span class="task-description" data-test="task-description">{{ task.description }}</span>
						}
						@if ((task.status && !canEdit()) || task.dueDate || estimate() || task.size || faces().shown.length) {
							<span class="task-facts" data-test="task-facts">
								@if (task.status && !canEdit()) {
									<span class="task-status" [attr.title]="'CHAT.TASKS.STATUS' | translate">
										<span class="status-tag" data-test="task-status-tag" [style.--status-color]="currentStatusColor()">{{ task.status }}</span>
									</span>
								}
								@if (task.dueDate) {
									<span
										class="task-fact"
										data-test="task-due"
										[class.overdue]="overdue()"
										[attr.title]="(overdue() ? 'CHAT.TASKS.OVERDUE' : 'CHAT.TASKS.DUE_DATE') | translate"
									>
										<nb-icon icon="calendar-outline"></nb-icon>{{ task.dueDate | date: 'mediumDate' : dueZone(task.dueDate) }}
									</span>
								}
								@if (estimate(); as label) {
									<span class="task-fact" data-test="task-estimate" [attr.title]="'CHAT.TASKS.ESTIMATE' | translate">
										<nb-icon icon="clock-outline"></nb-icon>{{ label }}
									</span>
								}
								@if (task.size) {
									<span class="task-fact" data-test="task-size" [attr.title]="'CHAT.TASKS.SIZE' | translate">
										<nb-icon icon="maximize-outline"></nb-icon>{{ task.size }}
									</span>
								}
								@if (faces().shown.length) {
									<span class="task-faces" data-test="task-faces" [attr.title]="faces().names">
										@for (person of faces().shown; track person.employeeId) {
											<ngx-chat-person-avatar [person]="person" size="tiny" [presence]="false"></ngx-chat-person-avatar>
										}
										@if (faces().more) {
											<span class="task-faces-more">+{{ faces().more }}</span>
										}
									</span>
								}
							</span>
						}
					} @else {
						<strong>{{ 'CHAT.MESSAGE.TASK' | translate }}</strong>
						<span class="task-id">{{ taskId() }}</span>
					}
				</span>
				<nb-icon class="task-go" icon="arrow-ios-forward-outline"></nb-icon>
			</a>
			@if (canEdit() && summary(); as task) {
				<div class="task-edit">
					<nb-select
						class="task-select task-status-select"
						size="tiny"
						optionsListClass="chat-task-options"
						fullWidth
						data-test="task-status"
						[optionsWidth]="224"
						[style.--status-color]="currentStatusColor()"
						[attr.aria-label]="'CHAT.TASKS.STATUS' | translate"
						[placeholder]="'CHAT.TASKS.NO_STATUS' | translate"
						[selected]="task.status ?? null"
						[disabled]="held()"
						(selectedChange)="pickStatus($event)"
					>
						<nb-select-label>
							<span class="status-tag" data-test="task-status-tag" [style.--status-color]="currentStatusColor()">{{ task.status }}</span>
						</nb-select-label>
						@for (choice of statusOptions(); track choice.name) {
							<nb-option class="task-status-option" [style.--status-color]="choice.color" [value]="choice.name">
								<span class="status-tag" [style.--status-color]="choice.color">{{ choice.name }}</span>
							</nb-option>
						}
						@if (task.status && !hasStatus(task.status)) {
							<nb-option class="task-status-option" [style.--status-color]="currentStatusColor()" [value]="task.status">
								<span class="status-tag" [style.--status-color]="currentStatusColor()">{{ task.status }}</span>
							</nb-option>
						}
					</nb-select>
					<nb-select
						class="task-select"
						size="tiny"
						optionsListClass="chat-task-options"
						fullWidth
						data-test="task-priority"
						[attr.aria-label]="'CHAT.TASKS.PRIORITY' | translate"
						[placeholder]="'CHAT.TASKS.NO_PRIORITY' | translate"
						[selected]="task.priority ?? ''"
						[disabled]="held()"
						(selectedChange)="pickPriority($event)"
					>
						<nb-option value=""><span class="option-text">{{ 'CHAT.TASKS.NO_PRIORITY' | translate }}</span></nb-option>
						@for (priority of priorities(); track priority) {
							<nb-option [value]="priority"><span class="option-text">{{ priority }}</span></nb-option>
						}
					</nb-select>
					<nb-select
						class="task-select"
						size="tiny"
						optionsListClass="chat-task-options"
						fullWidth
						multiple
						data-test="task-assignee"
						[attr.aria-label]="'CHAT.TASKS.ASSIGN' | translate"
						[placeholder]="'CHAT.TASKS.ASSIGNED' | translate: { count: 0 }"
						[selected]="task.assigneeIds ?? []"
						[disabled]="held()"
						(selectedChange)="pickAssignees($event)"
					>
						<nb-select-label>{{ 'CHAT.TASKS.ASSIGNED' | translate: { count: task.assigneeIds?.length ?? 0 } }}</nb-select-label>
						@for (person of people().list; track person.employeeId) {
							<nb-option [value]="person.employeeId"><span class="option-text">{{ person.name }}</span></nb-option>
						}
					</nb-select>
				</div>
			}
			@if (error(); as message) {
				<span class="task-error" role="alert" data-test="task-error">{{ message }}</span>
			}
			@if (unsynced() && !saving()) {
				<span class="task-error" role="alert" data-test="task-unsynced">
					{{ 'CHAT.TASKS.READ_FAILED' | translate }}
					<button type="button" class="task-retry" data-test="task-retry" (click)="retryRead()">{{ 'CHAT.RETRY' | translate }}</button>
				</span>
			}
		</div>
	`,
	styles: [
		`
			:host {
				display: block;
				width: min(34rem, 100%);
			}
			.task-card {
				display: flex;
				flex-direction: column;
				border: 1px solid var(--chat-border, rgba(127, 127, 127, 0.3));
				border-radius: var(--border-radius);
				background: var(--chat-raised, var(--chat-bg, transparent));
			}
			.task-card.busy {
				opacity: 0.7;
				cursor: progress;
			}
			.task-main {
				display: flex;
				border-radius: var(--border-radius) var(--border-radius) 0 0;
				align-items: flex-start;
				gap: 0.5rem;
				min-width: 0;
				padding: 0.4375rem 0.625rem;
				color: inherit;
				text-decoration: none;
				transition: background-color 0.12s ease;
			}
			.task-main:last-child {
				border-radius: var(--border-radius);
			}
			.task-main:hover,
			.task-main:focus-visible {
				background: var(--chat-hover, rgba(127, 127, 127, 0.08));
				text-decoration: none;
			}
			/* Level with the title's first line. */
			.task-icon {
				display: inline-flex;
				flex: 0 0 auto;
				color: var(--chat-muted, inherit);
			}
			.task-icon nb-icon {
				width: 1rem;
				height: 1rem;
			}
			.task-text {
				display: flex;
				flex-direction: column;
				flex: 1 1 auto;
				gap: 0.125rem;
				min-width: 0;
				font-size: 0.75rem;
			}
			.task-title {
				display: -webkit-box;
				overflow: hidden;
				-webkit-box-orient: vertical;
				-webkit-line-clamp: 2;
				overflow-wrap: anywhere;
				font-size: 0.75rem;
				font-weight: 600;
				line-height: 1.3;
			}
			/* Key · type · project (· status · priority for a reader who cannot change them), one line. */
			.task-meta {
				display: flex;
				align-items: center;
				min-width: 0;
				overflow: hidden;
				color: var(--chat-muted, inherit);
				font-size: 0.6875rem;
				white-space: nowrap;
			}
			.task-meta > * + *::before {
				content: '·';
				margin: 0 0.375rem;
			}
			.task-id,
			.task-fact-text {
				flex: 0 0 auto;
			}
			.task-status {
				display: inline-flex;
			}
			/*
			 * A status in its own colour, as the task page draws it (its status menu's tag): tinted, edged, the text leaning
			 * to the theme's so a dark colour stays readable on a dark page.
			 */
			.status-tag {
				--status-color: var(--gauzy-text-color-2, var(--chat-muted, #8f9bb3));
				display: inline-block;
				max-width: 100%;
				padding: 0.0625rem 0.375rem;
				overflow: hidden;
				border: 1px solid color-mix(in srgb, var(--status-color) 45%, transparent);
				border-radius: 0.1875rem;
				background-color: color-mix(in srgb, var(--status-color) 18%, transparent);
				color: color-mix(in srgb, var(--status-color) 55%, var(--gauzy-text-color-1, var(--chat-text, currentColor)));
				font-size: 0.6875rem;
				font-weight: 500;
				line-height: 1rem;
				text-overflow: ellipsis;
				white-space: nowrap;
				vertical-align: middle;
			}
			:host ::ng-deep nb-select.task-status-select .select-button:hover .status-tag,
			:host ::ng-deep nb-select.task-status-select .select-button:focus .status-tag {
				border-color: color-mix(in srgb, var(--status-color) 70%, transparent);
				background-color: color-mix(in srgb, var(--status-color) 30%, transparent);
			}
			/* A row of the open list: the one the task is in is tinted in its colour, and barred at its edge. */
			.task-status-option {
				--status-color: var(--gauzy-text-color-2, var(--chat-muted, #8f9bb3));
				--gauzy-overlay-item-active-background: color-mix(in srgb, var(--status-color) 14%, transparent);
				position: relative;
			}
			.task-status-option.selected::before {
				content: '';
				position: absolute;
				inset-block: 0;
				inset-inline-start: 0;
				width: 2px;
				background-color: var(--status-color);
			}
			.task-fact-text {
				text-transform: capitalize;
			}
			.task-project {
				flex: 0 1 auto;
				min-width: 0;
				overflow: hidden;
				text-overflow: ellipsis;
				text-transform: none;
			}
			.task-description {
				display: -webkit-box;
				margin-top: 0.125rem;
				overflow: hidden;
				-webkit-box-orient: vertical;
				-webkit-line-clamp: 2;
				overflow-wrap: anywhere;
				color: var(--chat-text-soft, inherit);
				font-size: 0.6875rem;
				line-height: 1.4;
			}
			/* Due date, estimate, size, and the assignees' faces. */
			.task-facts {
				display: flex;
				flex-wrap: wrap;
				align-items: center;
				gap: 0.25rem 0.75rem;
				margin-top: 0.25rem;
				color: var(--chat-muted, inherit);
				font-size: 0.6875rem;
			}
			.task-fact {
				display: inline-flex;
				align-items: center;
				gap: 0.25rem;
				white-space: nowrap;
				text-transform: capitalize;
			}
			.task-fact nb-icon {
				width: 0.75rem;
				height: 0.75rem;
			}
			.task-fact.overdue {
				color: var(--chat-danger, var(--color-danger-default, #d33));
			}
			.task-faces {
				display: inline-flex;
				align-items: center;
				margin-left: auto;
			}
			.task-faces ngx-chat-person-avatar {
				display: inline-flex;
				border-radius: 0.3125rem;
				box-shadow: 0 0 0 1.5px var(--chat-raised, var(--chat-bg, #fff));
			}
			.task-faces ngx-chat-person-avatar + ngx-chat-person-avatar {
				margin-left: -0.25rem;
			}
			.task-faces-more {
				margin-left: 0.25rem;
				font-size: 0.6875rem;
			}
			.task-go {
				flex: 0 0 auto;
				align-self: center;
				width: 0.875rem;
				height: 0.875rem;
				color: var(--chat-muted, inherit);
			}
			.task-edit {
				display: flex;
				gap: 0.375rem;
				padding: 0.375rem 0.625rem;
				border-top: 1px solid var(--chat-border, rgba(127, 127, 127, 0.3));
			}
			.task-select {
				flex: 1 1 0;
				min-width: 0;
				max-width: none;
			}
			/* The app's theme gives every select a form-field height (with !important): the card's are compact. */
			:host ::ng-deep nb-select.task-select .select-button {
				height: 1.5rem;
				min-height: 1.5rem !important;
				min-width: 0;
				padding: 0 1.375rem 0 0.5rem;
				font-size: 0.6875rem !important;
				font-weight: 400 !important;
				line-height: 1.5rem !important;
			}
			:host ::ng-deep nb-select.task-select .select-button nb-icon {
				right: 0.3125rem;
				width: 0.875rem;
				height: 0.875rem;
			}
			/* The open list is drawn outside the card (in the page's overlay), named by its class. */
			/* At least wide enough for a name on one line, though the button may be narrower. */
			::ng-deep nb-option-list.chat-task-options {
				min-width: 10rem !important;
				max-width: 16rem;
			}
			::ng-deep nb-option-list.chat-task-options .option-list {
				max-height: 14rem !important;
			}
			::ng-deep nb-option-list.chat-task-options .option-text {
				flex: 1 1 auto;
				min-width: 0;
				overflow: hidden;
				text-overflow: ellipsis;
			}
			::ng-deep nb-option-list.chat-task-options nb-option {
				align-items: center;
				padding: 0.3125rem 0.625rem !important;
				white-space: nowrap;
				font-size: 0.6875rem !important;
				font-weight: 400 !important;
				line-height: 1rem !important;
			}
			::ng-deep nb-option-list.chat-task-options nb-option nb-checkbox {
				flex: 0 0 auto;
				margin-right: 0.375rem;
			}
			::ng-deep nb-option-list.chat-task-options nb-option nb-checkbox .custom-checkbox {
				width: 0.75rem !important;
				height: 0.75rem !important;
				border-width: 1px !important;
				border-radius: 0.1875rem !important;
			}
			::ng-deep nb-option-list.chat-task-options nb-option nb-checkbox .custom-checkbox-icon {
				width: 70% !important;
			}
			.task-error {
				padding: 0 0.625rem 0.375rem;
				font-size: 0.6875rem;
				color: var(--chat-danger, var(--color-danger-default, #d33));
			}
			.task-retry {
				margin-left: 0.25rem;
				padding: 0;
				border: 0;
				background: none;
				color: inherit;
				font: inherit;
				text-decoration: underline;
				cursor: pointer;
			}
			@media (max-width: 30rem) {
				.task-edit {
					flex-wrap: wrap;
				}
				.task-select {
					flex-basis: calc(50% - 0.25rem);
				}
			}
		`
	]
})
export class TaskCardComponent {
	private readonly api = inject(ChatUiService);
	private readonly tasks = inject(ChatTasksService);
	private readonly store = inject(Store);
	private readonly translate = inject(TranslateService);
	private readonly destroyRef = inject(DestroyRef);

	/** The message that shows the task (the change goes through it). */
	readonly messageId = input.required<string>();
	readonly taskId = input.required<string>();
	/** The task's summary; null for a task the reader may not see, undefined while it is read. */
	readonly summary = input<ChatTaskSummary | null | undefined>(undefined);
	readonly people = input.required<ChatPeople>();
	/** Whether the reader may write in the conversation (a member, not archived, the message not deleted). */
	readonly editable = input(false);

	protected readonly statuses = signal<ChatTaskStatusChoice[]>([]);
	protected readonly priorities = computed(() => {
		const current = this.summary()?.priority;
		return current && !CHAT_TASK_PRIORITIES.includes(current) ? [current, ...CHAT_TASK_PRIORITIES] : [...CHAT_TASK_PRIORITIES];
	});
	/** The colour of the task's status: its record's in the list, or the record the task holds. */
	protected readonly currentStatusColor = computed(() => {
		const task = this.summary();
		const choice = this.statuses().find((item) => item.name === task?.status);
		return taskStatusColor(choice?.color ?? task?.statusColor);
	});
	/** The statuses the list offers, each with its colour. */
	protected readonly statusOptions = computed(() => {
		const task = this.summary();
		return this.statuses().map((choice) => ({
			name: choice.name,
			color: taskStatusColor(choice.color ?? (choice.name === task?.status ? task?.statusColor : null))
		}));
	});
	/** The estimate as hours and minutes, and whether the task is past its due date. */
	protected readonly estimate = computed(() => taskEstimateLabel(this.summary()?.estimate));
	/** Bumped when the task's due moment passes, so whether it is overdue is read again then (see the constructor). */
	private readonly clock = signal(0);
	protected readonly overdue = computed(() => {
		this.clock();
		return isTaskOverdue(this.summary());
	});
	/** The assignees' faces (the first few, the rest counted), and all their names for the hover. */
	protected readonly faces = computed(() => {
		const people = this.people();
		const assigned = (this.summary()?.assigneeIds ?? [])
			.map((id) => people.byEmployee.get(String(id)))
			.filter((person): person is ChatPerson => !!person);
		return { shown: assigned.slice(0, TASK_CARD_FACES), more: Math.max(assigned.length - TASK_CARD_FACES, 0), names: assigned.map((person) => person.name).join(', ') };
	});
	protected readonly saving = signal(false);
	/**
	 * The card changed the task but could not read it again: what it holds may be older than what is stored, so it takes
	 * no change (an assignee pick sends the whole list) until a read succeeds.
	 */
	protected readonly unsynced = signal(false);
	/** Whether the controls are held still: a change on its way, or a card that could not read its task again. */
	protected readonly held = computed(() => this.saving() || this.unsynced());
	protected readonly error = signal<string | null>(null);
	/** The task page's permission (the API checks it too). */
	protected readonly canEdit = computed(
		() => this.editable() && !!this.summary() && (this.store.hasPermission(PermissionsEnum.ORG_TASK_EDIT) || this.store.hasPermission(PermissionsEnum.ALL_ORG_EDIT))
	);

	constructor() {
		// The statuses of the task's project, read once per project for the page (shared by its cards).
		effect((onCleanup) => {
			const task = this.summary();
			if (!task || !this.canEdit()) return;
			const read = this.tasks
				.statusChoices(task)
				.pipe(takeUntilDestroyed(this.destroyRef))
				.subscribe((choices) => this.statuses.set(choices));
			onCleanup(() => read.unsubscribe());
		});
		// A task not yet due turns overdue at its due moment, with no new summary: the card wakes then (in steps for a date
		// past the longest timer). The timer goes with the task it was set for, and with the card.
		effect((onCleanup) => {
			const task = this.summary();
			this.clock();
			if (!task?.dueDate || task.resolvedAt || task.finished) return;
			const wait = taskDueMoment(task.dueDate) - Date.now();
			if (!Number.isFinite(wait) || wait < 0) return;
			const timer = setTimeout(() => this.clock.update((tick) => tick + 1), Math.min(wait + 1, MAX_TIMER_MS));
			onCleanup(() => clearTimeout(timer));
		});
	}

	/** The zone a due date is shown in: UTC for a picked day (saved as its midnight UTC), so it shows its own day everywhere. */
	protected dueZone(dueDate: string | Date | null | undefined): string | undefined {
		return isDayOnlyDue(dueDate) ? 'UTC' : undefined;
	}

	protected link(): string {
		return `${CHAT_TASK_LINK}/${encodeURIComponent(this.taskId())}`;
	}

	/** Whether the status list offers the task's status (a status the project no longer lists is still shown). */
	protected hasStatus(name: string): boolean {
		return this.statuses().some((choice) => choice.name === name);
	}

	protected pickStatus(name: string | null): void {
		const task = this.summary();
		if (!task || this.held() || !name || name === task.status) return;
		const choice = this.statuses().find((item) => item.name === name);
		this.save({ status: name, taskStatusId: choice?.id ?? null });
	}

	protected pickPriority(value: string | null): void {
		const task = this.summary();
		if (!task || this.held() || (value || null) === (task.priority ?? null)) return;
		this.save({ priority: value || null });
	}

	/**
	 * Saves the assignees as picked, keeping those the list does not offer: the people list leaves out inactive
	 * employees and those without a user (and stops at its limit), and the select answers only the ids it has options
	 * for — so they would be taken off the task without anyone picking them.
	 */
	protected pickAssignees(ids: string[] | null): void {
		const task = this.summary();
		if (!task || this.held()) return;
		const current = (task.assigneeIds ?? []).map(String);
		const offered = new Set(this.people().list.map((person) => String(person.employeeId)));
		const unlisted = current.filter((id) => !offered.has(id));
		const next = [...new Set([...(ids ?? []).map(String), ...unlisted])];
		if (next.length === current.length && next.every((id) => current.includes(id))) return;
		this.save({ assigneeEmployeeIds: next });
	}

	private save(input: IChatTaskUpdateInput): void {
		this.saving.set(true);
		this.error.set(null);
		this.api
			.updateTask(this.messageId(), this.taskId(), input)
			.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe({
				// The answer's task may come without its relations (no members after a status change): the card keeps its
				// full summary, reads the task again, and takes no other change before that read ends (an assignee pick
				// sends the whole list, which must be the stored one).
				next: () => this.readAgain(),
				error: (error) => {
					this.error.set(apiErrorMessage(error) ?? this.translate.instant('CHAT.TASKS.CHANGE_FAILED'));
					this.readAgain();
				}
			});
	}

	protected retryRead(): void {
		this.saving.set(true);
		this.readAgain();
	}

	/**
	 * Reads the task again, the controls held still until the read ends. Once it answers, the summary in place is at least
	 * as new as the change (the store keeps a read's answer unless a later read's is there); a failed read keeps the
	 * controls held, and offers to read again.
	 */
	private readAgain(): void {
		this.tasks
			.reload(this.taskId())
			.pipe(
				finalize(() => this.saving.set(false)),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe({
				next: (summary) => this.unsynced.set(summary === undefined),
				error: () => this.unsynced.set(true)
			});
	}
}
