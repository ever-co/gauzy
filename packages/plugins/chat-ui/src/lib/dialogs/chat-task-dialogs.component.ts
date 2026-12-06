import {
	ChangeDetectionStrategy,
	Component,
	computed,
	DestroyRef,
	ElementRef,
	inject,
	Injectable,
	NgZone,
	OnInit,
	signal,
	viewChild
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbCardModule, NbDialogRef, NbDialogService, NbIconModule, NbInputModule, NbSelectModule, NbSpinnerModule } from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { defer, EMPTY, forkJoin, from, Observable, of } from 'rxjs';
import { catchError, concatMap, distinctUntilChanged, map, skip, switchMap, tap, toArray } from 'rxjs/operators';
import {
	CHAT_MESSAGE_MAX_LENGTH,
	ChatConversationKindEnum,
	ChatVisibilityEnum,
	IChatConversationWithState,
	IChatCreateTaskResult,
	IChatMessageWithRelations,
	IChatTaskReference,
	IOrganization,
	IUser,
	PermissionsEnum
} from '@gauzy/contracts';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import { ChatTaskSummary, conversationChoices, sendToChatBody, taskTitleFromBody } from '../chat-tasks';
import { apiErrorMessage, ChatMemberIds, ChatPerson, conversationTitle, memberEmployeeIds, newNonce } from '../chat-ui.helpers';
import { ComposerSubmission, MessageComposerComponent } from '../components/message-composer/message-composer.component';
import { PersonAvatarComponent } from '../components/person-avatar/person-avatar.component';
import { TaskCardComponent } from '../components/task-card/task-card.component';
import { ChatAvailabilityService } from '../services/chat-availability.service';
import { ChatPeople, ChatPeopleService, EMPTY_PEOPLE } from '../services/chat-people.service';
import { ChatProjectChoice, ChatTasksService } from '../services/chat-tasks.service';
import { ChatUiService } from '../services/chat-ui.service';

const TASK_DIALOG_STYLES = `
		.dialog {
			width: min(32rem, 92vw);
			max-height: 85vh;
		}
		.text {
			margin: 0 0 0.75rem;
			font-size: 0.875rem;
			opacity: 0.8;
		}
		.field {
			display: flex;
			flex-direction: column;
			gap: 0.25rem;
			margin-bottom: 0.75rem;
			font-size: 0.8125rem;
		}
		.choices {
			max-height: 40vh;
			overflow-y: auto;
			margin: 0.25rem 0 0.75rem;
			padding: 0;
			list-style: none;
		}
		.choice {
			display: flex;
			align-items: center;
			gap: 0.5rem;
			width: 100%;
			padding: 0.375rem 0.5rem;
			border: 0;
			border-radius: 0.25rem;
			background: transparent;
			color: inherit;
			font-size: 0.875rem;
			text-align: left;
			cursor: pointer;
		}
		.choice:hover,
		.choice.selected {
			background: var(--background-basic-color-2);
		}
		.choice.selected {
			font-weight: 600;
		}
		.task {
			display: flex;
			gap: 0.5rem;
			align-items: baseline;
			margin: 0 0 0.75rem;
			font-size: 0.875rem;
		}
		.task-key {
			font-family: monospace;
			font-size: 0.75rem;
			opacity: 0.7;
		}
		.empty {
			padding: 0.5rem;
			font-size: 0.875rem;
			opacity: 0.7;
		}
		.error {
			margin: 0.5rem 0 0;
			color: var(--color-danger-default);
			font-size: 0.8125rem;
		}
		.footer {
			display: flex;
			justify-content: flex-end;
			gap: 0.5rem;
		}
		.loading {
			min-height: 5rem;
		}
	`;

/** What the page passes to the create-task dialog. */
export interface CreateTaskDialogContext {
	message: IChatMessageWithRelations;
	people: ChatPeople;
	conversationNames: ReadonlyMap<string, string>;
	organizationId: string | null;
	tenantId: string | null;
}

/**
 * "Create task from message": the title (the message's first line to start with), the project (optional) and the
 * people to assign (optional; the platform assigns the creator too). The task's description is the message, and the
 * message keeps a reference to the task (`POST /chat/messages/:id/create-task`). Closes with the API's answer.
 */
@Component({
	selector: 'ngx-chat-create-task-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [FormsModule, NbButtonModule, NbCardModule, NbInputModule, NbSelectModule, NbSpinnerModule, TranslatePipe],
	template: `
		<nb-card class="dialog" data-test="create-task-dialog">
			<nb-card-header>{{ 'CHAT.TASKS.CREATE_TITLE' | translate }}</nb-card-header>
			<nb-card-body>
				<p class="text">{{ 'CHAT.TASKS.CREATE_TEXT' | translate }}</p>
				<label class="field">
					<span>{{ 'CHAT.TASKS.TASK_TITLE' | translate }}</span>
					<input nbInput fullWidth data-test="task-title" [ngModel]="title()" (ngModelChange)="title.set($event)" maxlength="255" autofocus />
				</label>
				<label class="field">
					<span>{{ 'CHAT.TASKS.PROJECT' | translate }}</span>
					<nb-select fullWidth data-test="task-project" [selected]="projectId()" (selectedChange)="projectId.set($event)" [placeholder]="'CHAT.TASKS.NO_PROJECT' | translate">
						<nb-option [value]="null">{{ 'CHAT.TASKS.NO_PROJECT' | translate }}</nb-option>
						@for (project of projects(); track project.id) {
							<nb-option [value]="project.id">{{ project.name }}</nb-option>
						}
					</nb-select>
				</label>
				<label class="field">
					<span>{{ 'CHAT.TASKS.ASSIGNEES' | translate }}</span>
					<nb-select fullWidth multiple data-test="task-assignees" [selected]="assigneeIds()" (selectedChange)="assigneeIds.set($event ?? [])" [placeholder]="'CHAT.TASKS.ASSIGNEES_HINT' | translate">
						@for (person of context.people.list; track person.employeeId) {
							<nb-option [value]="person.employeeId">{{ person.name }}</nb-option>
						}
					</nb-select>
				</label>
				@if (error()) {
					<p class="error" role="alert">{{ error() }}</p>
				}
			</nb-card-body>
			<nb-card-footer class="footer">
				<button nbButton ghost type="button" (click)="ref.close(null)">{{ 'CHAT.DIALOG.CANCEL' | translate }}</button>
				<button nbButton status="primary" type="button" data-test="task-create" [disabled]="!canCreate()" (click)="create()">{{ 'CHAT.TASKS.CREATE' | translate }}</button>
			</nb-card-footer>
		</nb-card>
	`,
	styles: [TASK_DIALOG_STYLES]
})
export class CreateTaskDialogComponent implements OnInit {
	protected readonly ref = inject<NbDialogRef<CreateTaskDialogComponent>>(NbDialogRef);
	private readonly api = inject(ChatUiService);
	private readonly tasks = inject(ChatTasksService);
	private readonly translate = inject(TranslateService);
	private readonly destroyRef = inject(DestroyRef);

	/** Set by `NbDialogService.open(…, { context })`. */
	context: CreateTaskDialogContext = { message: null as unknown as IChatMessageWithRelations, people: EMPTY_PEOPLE, conversationNames: new Map(), organizationId: null, tenantId: null };

	protected readonly title = signal('');
	protected readonly projectId = signal<string | null>(null);
	protected readonly assigneeIds = signal<string[]>([]);
	protected readonly projects = signal<ChatProjectChoice[]>([]);
	protected readonly busy = signal(false);
	protected readonly error = signal<string | null>(null);
	protected readonly canCreate = computed(() => !!this.title().trim() && !this.busy());

	ngOnInit(): void {
		this.title.set(taskTitleFromBody(this.context.message?.body ?? '', this.context.people.byEmployee, this.context.conversationNames));
		if (this.context.organizationId) {
			this.tasks
				.projects(this.context.organizationId, this.context.tenantId)
				// Someone who may not list the projects still creates the task, without one.
				.pipe(
					catchError(() => of([] as ChatProjectChoice[])),
					takeUntilDestroyed(this.destroyRef)
				)
				.subscribe((projects) => this.projects.set(projects));
		}
	}

	protected create(): void {
		const title = this.title().trim();
		if (!title || this.busy() || !this.context.message) return;
		this.busy.set(true);
		this.error.set(null);
		this.api
			.createTask(this.context.message.id, {
				title,
				...(this.projectId() ? { projectId: this.projectId() as string } : {}),
				...(this.assigneeIds().length ? { assigneeEmployeeIds: this.assigneeIds() } : {})
			})
			.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe({
				next: (result: IChatCreateTaskResult) => {
					this.tasks.remember(result.task);
					this.ref.close(result);
				},
				error: (error) => {
					this.busy.set(false);
					this.error.set(apiErrorMessage(error) ?? this.translate.instant('CHAT.DIALOG.FAILED'));
				}
			});
	}
}

/**
 * "Create task from message" for the conversation and the thread alike: the dialog, a toast once the task exists, and
 * the message's new task reference (null when nothing was created). The caller adds it to the message as shown then
 * (`withTaskReference`), not to the message the dialog opened with, which may have changed meanwhile.
 */
@Injectable({ providedIn: 'root' })
export class ChatCreateTaskFlow {
	private readonly dialog = inject(NbDialogService);
	private readonly toastr = inject(ToastrService);

	open(context: CreateTaskDialogContext): Observable<IChatTaskReference | null> {
		return this.dialog.open(CreateTaskDialogComponent, { context: { context } }).onClose.pipe(
			map((result: IChatCreateTaskResult | null | undefined) => {
				if (!result?.task) return null;
				this.toastr.success('CHAT.TASKS.CREATED', { title: result.task.title });
				return result.reference;
			})
		);
	}
}

/**
 * Where a task can be sent: a conversation I am in, a public channel I am not in yet (joined on sending), or a person
 * I have no direct conversation with (started on sending).
 */
export type SendTaskChoice =
	| {
			kind: 'conversation' | 'joinable';
			id: string;
			title: string;
			icon: string;
			conversation: IChatConversationWithState;
			/** For a direct conversation, the other person: their picture stands for it, as in People. */
			person?: ChatPerson;
	  }
	| { kind: 'person'; id: string; title: string; person: ChatPerson };

/** The choices of one kind, under their heading: the first ones shown, and how many more the search matches. */
export interface SendTaskChoiceGroup {
	label: string;
	rows: SendTaskChoice[];
	more: number;
}

/** How many rows a group of the dropdown shows: a large organization's people are found by typing. */
const SEND_TASK_GROUP_ROWS = 50;

/** Where this browser keeps the conversations tasks went to lately, and how many it keeps. */
const SEND_TASK_RECENT_KEY = 'ngx-chat.send-task.recent';
const SEND_TASK_RECENT_MAX = 5;

/** What the "Send to chat" dialog answers: where the task went (the first conversation, and every pick's name). */
export interface SendTaskToChatResult {
	conversationId: string;
	title: string;
}

/**
 * "Send to chat" from a task: pick one of my conversations (favourites first, then the most recent), add a note if
 * wished, and the task goes there as a message in my name with the task's card (`taskId` on the send). Closes with
 * the conversation it went to. It opens as the docked chat window does (`SendTaskButtonComponent`): a card at the
 * bottom right of the screen, in the same bands and colours, its boxes framed as the composer's.
 */
@Component({
	selector: 'ngx-chat-send-task-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NgTemplateOutlet,
		NbButtonModule,
		NbIconModule,
		NbSpinnerModule,
		TranslatePipe,
		MessageComposerComponent,
		PersonAvatarComponent,
		TaskCardComponent
	],
	template: `
		<section
			class="panel"
			role="dialog"
			data-test="send-task-dialog"
			[attr.aria-label]="'CHAT.TASKS.SEND_TITLE' | translate"
			(keydown.escape)="onEscape($event)"
		>
			<!-- As the docked window's header: what it is and the close button; the task shows as its card, under the box. -->
			<header class="head">
				<div class="identity">
					<span class="name">{{ 'CHAT.TASKS.SEND_TITLE' | translate }}</span>
				</div>
				<button type="button" class="icon-button" data-test="send-task-close" [attr.aria-label]="'CHAT.VIEW.CLOSE' | translate" (click)="ref.close(null)">
					<nb-icon icon="close-outline" aria-hidden="true"></nb-icon>
				</button>
			</header>

			<!--
				Where it goes: one box, as a select of several. Clicked or typed in, it searches the channels, my
				conversations and the people, and lists what it finds under their headings in a dropdown over the card — the
				ones I sent tasks to lately first; a click picks a row or drops it, and the dropdown stays open for more. The
				picks then show in the box, and a click on it searches again.
			-->
			<div class="body">
				<span class="label" id="send-task-to-label">{{ 'CHAT.TASKS.SEND_TO' | translate }}</span>
				<div #picker class="picker">
					@if (targets().length && !listOpen()) {
						@let picks = targets();
						<button
							type="button"
							class="search picked"
							data-test="send-task-picked"
							aria-labelledby="send-task-to-label send-task-picked-name"
							aria-haspopup="listbox"
							[attr.aria-expanded]="false"
							[disabled]="busy()"
							(click)="openList()"
						>
							<span class="picked-faces">
								@for (picked of picks.slice(0, 3); track picked.id) {
									<ng-container *ngTemplateOutlet="choiceFace; context: { $implicit: picked }"></ng-container>
								}
							</span>
							<span class="choice-name" id="send-task-picked-name" [attr.title]="pickedNames()">{{ pickedNames() }}</span>
							@if (picks.length === 1 && picks[0].kind === 'joinable') {
								<span class="choice-hint">{{ 'CHAT.DIALOG.JOIN' | translate }}</span>
							}
							<nb-icon class="chevron" icon="chevron-down-outline" aria-hidden="true"></nb-icon>
						</button>
					}
					@if (!targets().length || listOpen()) {
						<span class="search">
							<nb-icon icon="search-outline" aria-hidden="true"></nb-icon>
							<input
								#search
								class="search-input"
								data-test="send-task-search"
								role="combobox"
								aria-autocomplete="list"
								aria-labelledby="send-task-to-label"
								aria-controls="send-task-choices"
								[attr.aria-expanded]="listOpen()"
								[attr.aria-activedescendant]="listOpen() && rows()[highlighted()] ? 'send-task-choice-' + highlighted() : null"
								[ngModel]="query()"
								[disabled]="busy()"
								(ngModelChange)="onQuery($event)"
								(click)="openList()"
								(keydown)="onSearchKey($event)"
								[placeholder]="'CHAT.TASKS.SEARCH_CONVERSATIONS' | translate"
							/>
							<!-- While the dropdown is open, its arrow closes it, as a select's does. -->
							@if (listOpen()) {
								<button
									type="button"
									class="search-close"
									data-test="send-task-list-close"
									[attr.aria-label]="'CHAT.VIEW.CLOSE' | translate"
									[attr.title]="'CHAT.VIEW.CLOSE' | translate"
									(mousedown)="$event.preventDefault()"
									(click)="finish()"
								>
									<nb-icon icon="chevron-up-outline" aria-hidden="true"></nb-icon>
								</button>
							}
						</span>
					}
					@if (listOpen()) {
						<div
							class="dropdown"
							id="send-task-choices"
							role="listbox"
							aria-multiselectable="true"
							[attr.aria-label]="'CHAT.TASKS.SEND_TO' | translate"
						>
							@if (loading()) {
								<div class="loading" [nbSpinner]="true" nbSpinnerSize="small" nbSpinnerStatus="basic"></div>
							} @else if (loadFailed()) {
								<p class="error" role="alert">
									{{ 'CHAT.ERROR' | translate }}
									<button nbButton ghost size="tiny" type="button" data-test="send-task-retry" (click)="load()">{{ 'CHAT.RETRY' | translate }}</button>
								</p>
							} @else {
								@for (group of groups(); track group.label) {
									<div class="choice-group" role="group" [attr.aria-label]="group.label | translate">
										<span class="choice-group-label" aria-hidden="true">{{ group.label | translate }}</span>
										@for (row of group.rows; track row.id) {
											@let index = indexOf(row);
											<button
												type="button"
												class="choice"
												role="option"
												tabindex="-1"
												[id]="'send-task-choice-' + index"
												[class.selected]="isPicked(row.id)"
												[class.highlighted]="highlighted() === index"
												[attr.aria-selected]="isPicked(row.id)"
												[attr.data-test]="'send-task-to-' + row.id"
												(mousedown)="$event.preventDefault()"
												(mouseenter)="highlighted.set(index)"
												(click)="pick(row.id)"
											>
												<ng-container *ngTemplateOutlet="choiceFace; context: { $implicit: row }"></ng-container>
												<span class="choice-name" [attr.title]="row.title">{{ row.title }}</span>
												@if (row.kind === 'joinable') {
													<span class="choice-hint">{{ 'CHAT.DIALOG.JOIN' | translate }}</span>
												}
												<nb-icon
													class="choice-check"
													icon="checkmark-outline"
													aria-hidden="true"
													[class.on]="isPicked(row.id)"
												></nb-icon>
											</button>
										}
										@if (group.more) {
											<span class="choice-more">{{ 'CHAT.TASKS.MORE_MATCHES' | translate: { count: group.more } }}</span>
										}
									</div>
								} @empty {
									<p class="empty">{{ 'CHAT.TASKS.NO_CONVERSATIONS' | translate }}</p>
								}
							}
							<!-- Along the dropdown's bottom, always in sight: how many are picked, and Done to close it. -->
							<div class="dropdown-foot">
								<span class="dropdown-count" aria-live="polite">
									{{ targets().length ? ('CHAT.TASKS.PICKED' | translate: { count: targets().length }) : ('CHAT.TASKS.PICK_HINT' | translate) }}
								</span>
								<button
									type="button"
									class="done"
									data-test="send-task-list-done"
									[class.ready]="targets().length > 0"
									(mousedown)="$event.preventDefault()"
									(click)="finish()"
								>
									{{ 'BUTTONS.DONE' | translate }}
								</button>
							</div>
						</div>
					}
				</div>
			</div>

			<!--
				A choice's picture: a person's avatar — a direct conversation's other person's too — or the conversation's
				icon in a disc of the avatar's size.
			-->
			<ng-template #choiceFace let-row>
				@if (row.person) {
					<ngx-chat-person-avatar [person]="row.person" size="small" [round]="true"></ngx-chat-person-avatar>
				} @else {
					<span class="choice-icon" aria-hidden="true">
						<nb-icon [icon]="row.icon"></nb-icon>
					</span>
				}
			</ng-template>

			<!--
				What the message carries, as the conversation will show it: the task's card, read only here. Then the note
				in the chat's own composer, as the docked window writes: formatting, mentions, emoji and files. It starts
				with the task's key and title, so the task can go without a note; it can be written in once a conversation
				is picked. Its assignees can be mentioned with it in one click.
			-->
			<div class="write">
				@if (summary(); as task) {
					<div class="preview" data-test="send-task-summary">
						<ngx-chat-task-card messageId="" [taskId]="taskId" [summary]="task" [people]="people()" [editable]="false"></ngx-chat-task-card>
					</div>
				}
				<div class="write-head">
					<span class="label">{{ 'CHAT.TASKS.NOTE' | translate }}</span>
					@if (assignees().length) {
						<button
							type="button"
							class="mention-toggle"
							data-test="send-task-mention-assignees"
							[class.on]="mentionAssignees()"
							[attr.aria-pressed]="mentionAssignees()"
							[attr.title]="'CHAT.TASKS.MENTION_ASSIGNEES_HINT' | translate: { names: assigneeNames() }"
							[disabled]="busy()"
							(click)="mentionAssignees.set(!mentionAssignees())"
						>
							<nb-icon [icon]="mentionAssignees() ? 'checkmark-square-2-outline' : 'square-outline'" aria-hidden="true"></nb-icon>
							<span>{{ 'CHAT.TASKS.MENTION_ASSIGNEES' | translate: { count: assignees().length } }}</span>
						</button>
					}
				</div>
				<ngx-chat-message-composer
					data-test="send-task-note"
					[people]="people()"
					[placeholder]="'CHAT.TASKS.NOTE' | translate"
					[disabled]="!targets().length || busy() || !taskId"
					[memberIds]="memberIds()"
					[meEmployeeId]="meEmployeeId"
					[initialBody]="initialNote()"
					[canAttach]="canAttach()"
					(submitted)="send($event)"
				></ngx-chat-message-composer>
				@if (error()) {
					<p class="error" role="alert">{{ error() }}</p>
				}
			</div>
		</section>
	`,
	styles: [
		`
			:host {
				display: block;
			}
			/* The docked chat window's card: its width, border, radius, surface and shadow. */
			.panel {
				--dock-line: var(--gauzy-border-default-color);
				--dock-muted: var(--gauzy-text-color-2);
				--dock-hover: var(--gauzy-hover-tint);
				--dock-accent: var(--color-primary-default);
				--dock-frame: var(--border-basic-color-4, rgba(127, 127, 127, 0.35));
				/* The docked window's colours for the chat's composer. */
				--chat-bg: var(--gauzy-card-1, var(--card-background-color));
				--chat-raised: var(--gauzy-card-1, var(--card-background-color));
				--chat-border: var(--gauzy-border-default-color);
				--chat-border-strong: var(--border-basic-color-4);
				--chat-hover: var(--gauzy-hover-tint);
				--chat-active-tint: var(--gauzy-active-tint);
				--chat-elevated: var(--gauzy-sidebar-background-3);
				--chat-message-hover: var(--gauzy-sidebar-background-4);
				--chat-composer-bar: var(--gauzy-sidebar-background-4);
				--chat-reaction-bg: var(--gauzy-sidebar-background-3);
				--chat-code-bg: var(--gauzy-sidebar-background-3);
				--chat-text: var(--text-basic-color);
				--chat-text-soft: var(--text-hint-color);
				--chat-muted: var(--text-hint-color);
				--chat-accent: var(--color-primary-default);
				--chat-accent-soft: var(--color-primary-transparent-100);
				--chat-accent-soft-2: var(--color-primary-transparent-200);
				--chat-on-accent: var(--text-control-color);
				--chat-send: var(--color-primary-default);
				--chat-link: var(--text-primary-color);
				--chat-mention-chip-bg: var(--color-primary-transparent-200);
				--chat-mention-chip-text: var(--text-primary-color);
				--chat-danger: var(--color-danger-default);
				display: flex;
				flex-direction: column;
				width: 25rem;
				max-width: calc(100vw - 2rem);
				max-height: calc(100vh - 3rem);
				border: 1px solid var(--dock-line);
				border-radius: calc(var(--border-radius) * 2);
				background: var(--gauzy-card-1);
				box-shadow: 0 0.25rem 1.5rem rgba(0, 0, 0, 0.2);
				color: var(--gauzy-text-color-1, inherit);
			}
			.head {
				display: flex;
				align-items: center;
				gap: 0.625rem;
				min-width: 0;
				padding: 0.75rem 0.75rem 0.75rem 1.25rem;
				border-bottom: 1px solid var(--dock-line);
			}
			.identity {
				flex: 1 1 auto;
				display: flex;
				flex-direction: column;
				min-width: 0;
			}
			.name,
			.position {
				overflow: hidden;
				white-space: nowrap;
				text-overflow: ellipsis;
			}
			.name {
				font-size: 0.875rem;
				font-weight: 600;
				line-height: 1.25rem;
			}
			.position {
				color: var(--dock-muted);
				font-size: 0.75rem;
				line-height: 1rem;
			}
			.task-key {
				margin-right: 0.25rem;
				font-variant-numeric: tabular-nums;
			}
			.icon-button {
				display: inline-flex;
				flex: 0 0 auto;
				align-items: center;
				justify-content: center;
				width: 1.75rem;
				height: 1.75rem;
				padding: 0;
				border: 0;
				border-radius: calc(var(--border-radius) * 1.25);
				background: transparent;
				color: var(--dock-muted);
				cursor: pointer;
				transition: background-color 0.1s ease, color 0.1s ease;
			}
			.icon-button nb-icon {
				font-size: 1.125rem;
			}
			.icon-button:hover,
			.icon-button:focus-visible {
				background: var(--dock-hover);
				color: var(--gauzy-text-color-1, inherit);
			}
			.icon-button:focus-visible,
			.choice:focus-visible {
				outline: 2px solid var(--dock-accent);
				outline-offset: -2px;
			}
			/* One line: the label and the box. The dropdown lies over the card, so nothing here clips it. */
			.body {
				padding: 0.75rem 1.25rem;
			}
			.label {
				display: block;
				color: var(--dock-muted);
				font-size: 0.75rem;
				font-weight: 500;
				line-height: 1rem;
			}
			.body > .label {
				margin-bottom: 0.375rem;
			}
			/* The anchor of the dropdown. */
			.picker {
				position: relative;
			}
			/* The search box: its icon inside the frame, the frame as the composer's. */
			.search {
				display: flex;
				align-items: center;
				gap: 0.5rem;
				height: 2.25rem;
				padding: 0 0.75rem;
				border: 1px solid var(--dock-frame);
				border-radius: 0.5rem;
				background: var(--gauzy-card-1, transparent);
				transition: border-color 0.12s ease, box-shadow 0.12s ease;
			}
			.search:focus-within {
				border-color: var(--text-hint-color, rgba(127, 127, 127, 0.7));
				box-shadow: 0 0.0625rem 0.375rem rgba(0, 0, 0, 0.08);
			}
			.search nb-icon {
				flex: 0 0 auto;
				font-size: 1rem;
				color: var(--dock-muted);
			}
			/*
			 * The box is the frame around it: the app's global input rules (their border, shadow, background and
			 * height, some with !important) would draw a second box inside it.
			 */
			.search-input {
				flex: 1 1 auto;
				min-width: 0;
				height: 100% !important;
				min-height: 0 !important;
				margin: 0;
				padding: 0 !important;
				border: 0 !important;
				border-radius: 0 !important;
				outline: 0;
				box-shadow: none !important;
				background: transparent !important;
				color: var(--text-basic-color, inherit);
				font: inherit;
				font-size: 0.8125rem;
			}
			.search-input::placeholder {
				color: var(--text-hint-color);
			}
			/* The pick in the box, as a select shows its value: its picture, its name, and the chevron to change it. */
			.picked {
				width: 100%;
				min-width: 0;
				padding: 0 0.5rem 0 0.375rem;
				color: inherit;
				font: inherit;
				font-size: 0.8125rem;
				text-align: left;
				cursor: pointer;
			}
			.picked:hover {
				border-color: var(--text-hint-color, rgba(127, 127, 127, 0.7));
			}
			.picked:focus-visible {
				outline: 2px solid var(--dock-accent);
				outline-offset: -2px;
			}
			.picked .chevron {
				font-size: 1rem;
			}
			/* The first picks' pictures, overlapping as the docked window's faces, each ringed in the card's colour. */
			.picked-faces {
				display: inline-flex;
				flex: 0 0 auto;
				align-items: center;
			}
			.picked-faces > * {
				border-radius: 50%;
				box-shadow: 0 0 0 2px var(--gauzy-card-1);
			}
			.picked-faces > * + * {
				margin-left: -0.375rem;
			}
			/*
			 * The conversations, as the window's member dropdown lists a team's members — under the box, over the card,
			 * with its border, radius and shadow; it scrolls past a few rows.
			 */
			.dropdown {
				position: absolute;
				top: calc(100% + 0.25rem);
				left: 0;
				right: 0;
				z-index: 10;
				/* Held over the composer band under it: the card sits near the bottom of the screen. */
				max-height: min(14rem, 40vh);
				padding: 0.25rem;
				overflow-y: auto;
				border: 1px solid var(--dock-line);
				border-radius: calc(var(--border-radius) * 1.5);
				background: var(--gauzy-card-1);
				box-shadow: 0 0.5rem 1.5rem rgba(0, 0, 0, 0.25);
			}
			.choice-group + .choice-group {
				margin-top: 0.5rem;
			}
			/* The box's arrow while the dropdown is open: a quiet icon button that closes it. */
			.search-close {
				display: inline-flex;
				flex: 0 0 auto;
				align-items: center;
				justify-content: center;
				width: 1.5rem;
				height: 1.5rem;
				margin-right: -0.375rem;
				padding: 0;
				border: 0;
				border-radius: calc(var(--border-radius) * 1.25);
				background: transparent;
				cursor: pointer;
				transition: background-color 0.1s ease;
			}
			.search-close:hover,
			.search-close:focus-visible {
				background: var(--dock-hover);
			}
			/* The dropdown's last line, held at its bottom while the rows scroll: how many are picked, and Done. */
			.dropdown-foot {
				position: sticky;
				bottom: -0.25rem;
				z-index: 1;
				display: flex;
				align-items: center;
				justify-content: space-between;
				gap: 0.5rem;
				margin: 0.25rem -0.25rem -0.25rem;
				padding: 0.25rem 0.375rem 0.25rem 0.75rem;
				border-top: 1px solid var(--dock-line);
				background: var(--gauzy-card-1);
			}
			.dropdown-count {
				min-width: 0;
				overflow: hidden;
				white-space: nowrap;
				text-overflow: ellipsis;
				color: var(--dock-muted);
				font-size: 0.75rem;
			}
			/* Done: soft grey until something is picked, then the composer's send colour. */
			.done {
				flex: 0 0 auto;
				height: 1.375rem;
				padding: 0 0.5rem;
				border: 0;
				border-radius: 0.25rem;
				background: var(--dock-hover);
				color: var(--gauzy-text-color-1, inherit);
				font: inherit;
				font-size: 0.6875rem;
				font-weight: 600;
				line-height: 1;
				cursor: pointer;
				transition: background-color 0.12s ease, color 0.12s ease, filter 0.12s ease;
			}
			.done.ready {
				background: var(--color-primary-default);
				color: var(--text-control-color, #fff);
			}
			.done:hover {
				filter: brightness(1.08);
			}
			.done:focus-visible,
			.search-close:focus-visible {
				outline: 2px solid var(--dock-accent);
				outline-offset: 1px;
			}
			/* Channels, Direct messages, People: a quiet heading over each kind. */
			.choice-group-label {
				display: block;
				padding: 0.25rem 0.5rem;
				color: var(--dock-muted);
				font-size: 0.75rem;
				font-weight: 600;
				line-height: 1rem;
			}
			.choice {
				display: flex;
				align-items: center;
				gap: 0.625rem;
				width: 100%;
				min-width: 0;
				padding: 0.375rem 0.5rem;
				border: 0;
				border-radius: calc(var(--border-radius) * 1.25);
				background: transparent;
				color: inherit;
				font: inherit;
				font-size: 0.8125rem;
				line-height: 1.125rem;
				text-align: left;
				cursor: pointer;
				transition: background-color 0.1s ease;
			}
			.choice:hover,
			.choice.highlighted {
				background: var(--dock-hover);
			}
			.choice.selected {
				background: var(--gauzy-active-tint, var(--dock-hover));
				font-weight: 600;
			}
			.choice-icon {
				display: inline-flex;
				flex: 0 0 auto;
				align-items: center;
				justify-content: center;
				/* A person's small avatar's size, so the names line up. */
				width: 1.5rem;
				height: 1.5rem;
				border-radius: 50%;
				background: var(--gauzy-sidebar-background-3, var(--dock-hover));
				color: var(--dock-muted);
			}
			.choice-icon nb-icon {
				font-size: 0.875rem;
			}
			.choice ngx-chat-person-avatar,
			.picked ngx-chat-person-avatar {
				flex: 0 0 auto;
			}
			.choice-name {
				flex: 1 1 auto;
				min-width: 0;
				overflow: hidden;
				white-space: nowrap;
				text-overflow: ellipsis;
			}
			/* A public channel I am not in yet: sending joins it. */
			.choice-hint {
				flex: 0 0 auto;
				color: var(--dock-muted);
				font-size: 0.75rem;
				font-weight: 400;
			}
			/* Under a group cut short: how many more it holds, found by typing. */
			.choice-more {
				display: block;
				padding: 0.25rem 0.5rem;
				color: var(--dock-muted);
				font-size: 0.75rem;
				font-style: italic;
			}
			/* A picked row's check, at its end; the room is kept on every row so the names line up. */
			.choice-check {
				flex: 0 0 auto;
				font-size: 1rem;
				color: var(--dock-accent);
				visibility: hidden;
			}
			.choice-check.on {
				visibility: visible;
			}
			.empty {
				margin: 0;
				padding: 0.5rem;
				color: var(--dock-muted);
				font-size: 0.8125rem;
			}
			.error {
				margin: 0.5rem 0 0;
				color: var(--color-danger-default);
				font-size: 0.8125rem;
				line-height: 1.125rem;
			}
			.dropdown .error {
				margin: 0;
				padding: 0.5rem;
			}
			.loading {
				min-height: 4rem;
			}
			/* The note in the composer, as the window's writing band; the composer's hint line under its frame gives the bottom its room. */
			.write {
				display: flex;
				flex-direction: column;
				gap: 0.375rem;
				padding: 0.75rem 1.25rem 0.25rem;
				border-top: 1px solid var(--dock-line);
			}
			.write .error {
				margin: 0 0 0.5rem;
			}
			/* The task's card as the conversation shows it, read only here: a click on it would only reopen this page. */
			.preview {
				margin-bottom: 0.375rem;
				pointer-events: none;
			}
			.preview ngx-chat-task-card {
				display: block;
			}
			/* The note's label, and the assignees' mention at the other end of the line. */
			.write-head {
				display: flex;
				align-items: center;
				justify-content: space-between;
				gap: 0.5rem;
				min-width: 0;
			}
			.mention-toggle {
				display: inline-flex;
				flex: 0 1 auto;
				align-items: center;
				gap: 0.25rem;
				min-width: 0;
				padding: 0.125rem 0.375rem;
				border: 0;
				border-radius: calc(var(--border-radius) * 1.25);
				background: transparent;
				color: var(--dock-muted);
				font: inherit;
				font-size: 0.75rem;
				line-height: 1rem;
				cursor: pointer;
				transition: background-color 0.1s ease, color 0.1s ease;
			}
			.mention-toggle span {
				overflow: hidden;
				white-space: nowrap;
				text-overflow: ellipsis;
			}
			.mention-toggle nb-icon {
				flex: 0 0 auto;
				font-size: 1rem;
			}
			.mention-toggle:hover:not(:disabled),
			.mention-toggle:focus-visible {
				background: var(--dock-hover);
				color: var(--gauzy-text-color-1, inherit);
			}
			.mention-toggle.on {
				color: var(--gauzy-text-color-1, inherit);
			}
			.mention-toggle.on nb-icon {
				color: var(--dock-accent);
			}
			.mention-toggle:focus-visible {
				outline: 2px solid var(--dock-accent);
				outline-offset: -2px;
			}
			.mention-toggle:disabled {
				cursor: default;
				opacity: 0.6;
			}
		`
	]
})
export class SendTaskToChatDialogComponent implements OnInit {
	protected readonly ref = inject<NbDialogRef<SendTaskToChatDialogComponent>>(NbDialogRef);
	private readonly api = inject(ChatUiService);
	private readonly tasks = inject(ChatTasksService);
	private readonly peopleService = inject(ChatPeopleService);
	private readonly availability = inject(ChatAvailabilityService);
	private readonly store = inject(Store);
	private readonly translate = inject(TranslateService);
	private readonly destroyRef = inject(DestroyRef);

	/** Set by `NbDialogService.open(…, { context })`. */
	taskId = '';

	protected readonly conversations = signal<IChatConversationWithState[]>([]);
	/** The public channels of the organization, for those I am not in yet. */
	protected readonly openChannels = signal<IChatConversationWithState[]>([]);
	protected readonly people = signal<ChatPeople>(EMPTY_PEOPLE);
	protected readonly summary = signal<ChatTaskSummary | null>(null);
	protected readonly query = signal('');
	/** The picks, in the order they were picked. */
	protected readonly selectedIds = signal<string[]>([]);
	/** The conversations I sent tasks to lately, newest first (this browser's memory, per user and organization). */
	private readonly recentIds = signal<string[]>([]);
	/** Whether the task's assignees are mentioned with the note. */
	protected readonly mentionAssignees = signal(false);
	protected readonly loading = signal(true);
	protected readonly loadFailed = signal(false);
	protected readonly busy = signal(false);
	protected readonly error = signal<string | null>(null);
	protected meEmployeeId: string | null = null;
	/** Files go with the note for those who may upload documents, as in the docked window. */
	protected readonly canAttach = toSignal(
		(this.store.userRolePermissions$ as Observable<unknown>).pipe(
			map(() => this.store.hasPermission(PermissionsEnum.DOCS_CREATE)),
			distinctUntilChanged()
		),
		{ initialValue: this.store.hasPermission(PermissionsEnum.DOCS_CREATE) }
	);
	/** The note starts as the task's key and title, which is what goes when the note is left as it is. */
	protected readonly initialNote = computed(() => {
		const summary = this.summary();
		return summary ? sendToChatBody('', summary) : null;
	});
	private readonly composer = viewChild(MessageComposerComponent);
	/** The search box, which gets the keyboard when the card opens, as the docked window's composer does. */
	private readonly search = viewChild<ElementRef<HTMLInputElement>>('search');
	/**
	 * The idempotency key of the last send to each pick, with what it sent: a retry of the same message to the same
	 * conversation (the answer lost, the message maybe stored) reuses it, so the platform answers the stored message,
	 * not a copy.
	 */
	private readonly attempts = new Map<string, { key: string; nonce: string }>();
	/** The conversation a channel joined or a person's direct conversation turned out to be: a retry goes there at once. */
	private readonly resolved = new Map<string, string>();
	/** The card was closed: a send that outlives it answers nothing on screen. */
	private destroyed = false;

	/**
	 * Every choice, built, titled and sorted once per change of what was read — not on every keystroke: the channels —
	 * mine (favourites, then the most recent), then the public ones I may join — my direct and group conversations, and
	 * the people I have no direct conversation with yet. Each carries the text a search matches: its title in lower
	 * case, a channel's without its `#`, so "#gen" and "gen" both find #general.
	 */
	private readonly choices = computed(() => {
		const conversations = this.conversations();
		const mine = conversationChoices(conversations, '', (conversation) => this.titleOf(conversation));
		const mineIds = new Set(conversations.map((conversation) => String(conversation.id)));
		const channels = mine
			.filter((conversation) => conversation.kind === ChatConversationKindEnum.CHANNEL)
			.map((conversation) => this.conversationChoice(conversation, 'conversation'));
		const joinable = this.openChannels()
			.filter(
				(conversation) =>
					conversation.kind === ChatConversationKindEnum.CHANNEL && !mineIds.has(String(conversation.id)) && !conversation.archivedAt
			)
			.map((conversation) => this.conversationChoice(conversation, 'joinable'))
			.sort((a, b) => a.title.localeCompare(b.title));
		const direct = mine
			.filter((conversation) => conversation.kind !== ChatConversationKindEnum.CHANNEL)
			.map((conversation) => this.conversationChoice(conversation, 'conversation'));
		// Someone I already talk to one-on-one is found under the direct messages.
		const talkedTo = new Set(
			conversations
				.filter((conversation) => conversation.kind === ChatConversationKindEnum.DIRECT)
				.flatMap((conversation) => (conversation.members ?? []).map((member) => String(member.employeeId)))
		);
		const people: SendTaskChoice[] = this.people()
			.list.filter((person) => person.employeeId !== this.meEmployeeId && !talkedTo.has(person.employeeId))
			.map((person): SendTaskChoice => ({ kind: 'person', id: `person:${person.employeeId}`, title: person.name, person }))
			.sort((a, b) => a.title.localeCompare(b.title));
		const all = [...channels, ...joinable, ...direct, ...people];
		return {
			channels: [...channels, ...joinable],
			direct,
			people,
			byId: new Map(all.map((row) => [row.id, row])),
			searchText: new Map(all.map((row) => [row, row.title.toLowerCase().replace(/^#/, '')]))
		};
	});

	/** What the search finds, in the dropdown. */
	protected readonly groups = computed(() => this.groupsFor(this.query()));
	/** The dropdown's rows in order, for the arrow keys, and each one's place among them. */
	protected readonly rows = computed(() => this.groups().flatMap((group) => group.rows));
	/** By the row itself: a recent conversation is listed twice, under Recent and under its own heading. */
	private readonly rowIndex = computed(() => new Map(this.rows().map((row, index) => [row, index])));
	/** Whether the dropdown is open, and the row the arrow keys are on. */
	protected readonly listOpen = signal(false);
	protected readonly highlighted = signal(0);
	private readonly picker = viewChild<ElementRef<HTMLElement>>('picker');

	/**
	 * What a search finds, in groups: the conversations I sent tasks to lately under Recent (and under their own
	 * heading too), then the channels, the direct and group conversations and the people. Empty groups are left out,
	 * and a group shows its first rows only — typing narrows the rest down. As in the composer, a search that starts
	 * with `#` finds only channels, and one that starts with `@` only people (my direct and group conversations, and
	 * the others); the rest of it is the name.
	 */
	private groupsFor(query: string): SendTaskChoiceGroup[] {
		const typed = (query ?? '').trim();
		const scope = typed.startsWith('#') ? 'channels' : typed.startsWith('@') ? 'people' : 'all';
		const needle = (scope === 'all' ? typed : typed.slice(1)).trim().toLowerCase();
		const { channels, direct, people, byId, searchText } = this.choices();
		const matching = (rows: SendTaskChoice[]) => (needle ? rows.filter((row) => searchText.get(row)?.includes(needle)) : rows);

		const channelRows = scope === 'people' ? [] : matching(channels);
		const directRows = scope === 'channels' ? [] : matching(direct);
		const peopleRows = scope === 'channels' ? [] : matching(people);
		// Each recent row is a copy, so the arrow keys tell it from the same conversation under its own heading.
		const shown = new Set([...channelRows, ...directRows]);
		const recent = this.recentIds()
			.map((id) => byId.get(id))
			.filter((row): row is SendTaskChoice => !!row && shown.has(row))
			.map((row) => ({ ...row }));

		return [
			{ label: 'CHAT.TASKS.RECENT', rows: recent },
			{ label: 'CHAT.LIST.CHANNELS', rows: channelRows },
			{ label: 'CHAT.LIST.DIRECT', rows: directRows },
			{ label: 'CHAT.DIALOG.PEOPLE', rows: peopleRows }
		]
			.filter((group) => group.rows.length > 0)
			.map(({ label, rows }) => ({
				label,
				rows: rows.slice(0, SEND_TASK_GROUP_ROWS),
				more: Math.max(rows.length - SEND_TASK_GROUP_ROWS, 0)
			}));
	}
	/** The picks: where the task goes, in the order they were picked. */
	protected readonly targets = computed(() => {
		const { byId } = this.choices();
		return this.selectedIds()
			.map((id) => byId.get(id))
			.filter((row): row is SendTaskChoice => !!row);
	});
	private readonly pickedIds = computed(() => new Set(this.selectedIds()));
	protected readonly pickedNames = computed(() =>
		this.targets()
			.map((row) => row.title)
			.join(', ')
	);
	/**
	 * The members of where it goes, for the composer's `@` suggestions: a person's are the two of us. With several
	 * picks, anyone may be suggested.
	 */
	protected readonly memberIds = computed<ChatMemberIds | null>(() => {
		const targets = this.targets();
		if (targets.length !== 1) return null;
		const [target] = targets;
		if (target.kind === 'person') {
			return { ids: new Set([target.person.employeeId, ...(this.meEmployeeId ? [this.meEmployeeId] : [])]), complete: true };
		}
		return memberEmployeeIds(target.conversation);
	});
	/** The task's assignees but me, as the chat knows them, to mention with the note. */
	protected readonly assignees = computed(() => {
		const byEmployee = this.people().byEmployee;
		return (this.summary()?.assigneeIds ?? [])
			.filter((id) => String(id) !== this.meEmployeeId)
			.map((id) => byEmployee.get(String(id)))
			.filter((person): person is ChatPerson => !!person);
	});
	protected readonly assigneeNames = computed(() =>
		this.assignees()
			.map((person) => person.name)
			.join(', ')
	);

	constructor() {
		// Every click on the page is watched outside Angular: only one that closes the open dropdown comes back in, so
		// the others check nothing.
		const zone = inject(NgZone);
		const onClick = (event: MouseEvent) => {
			if (this.listOpen()) zone.run(() => this.onDocumentClick(event));
		};
		zone.runOutsideAngular(() => document.addEventListener('click', onClick));
		this.destroyRef.onDestroy(() => {
			document.removeEventListener('click', onClick);
			this.destroyed = true;
		});
	}

	ngOnInit(): void {
		const user = this.store.user as (IUser & { employee?: { id?: string }; employeeId?: string }) | null;
		this.meEmployeeId = user?.employee?.id ? String(user.employee.id) : user?.employeeId ? String(user.employeeId) : null;
		this.recentIds.set(this.readRecent());
		this.load();
		setTimeout(() => this.search()?.nativeElement.focus());
	}

	/** Where this browser keeps the recent conversations: per user and organization. */
	private recentKey(): string | null {
		const user = this.store.user as IUser | null;
		const organization = this.store.selectedOrganization as IOrganization | null;
		return user?.id && organization?.id ? `${SEND_TASK_RECENT_KEY}:${user.id}:${organization.id}` : null;
	}

	private readRecent(): string[] {
		const key = this.recentKey();
		if (!key) return [];
		try {
			const stored = JSON.parse(localStorage.getItem(key) ?? '[]');
			return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string').slice(0, SEND_TASK_RECENT_MAX) : [];
		} catch {
			// No storage (a private window, blocked site data): nothing is recent.
			return [];
		}
	}

	/**
	 * The conversations a task just went to come first next time. Merged with what is stored now, not with what this
	 * card read when it opened: another card may have sent a task meanwhile (this one's send outlives it).
	 */
	private rememberRecent(conversationIds: readonly string[], key = this.recentKey()): void {
		if (!key || !conversationIds.length) return;
		let stored: string[] = this.recentIds();
		try {
			// Only a list actually stored replaces the card's own: nothing stored (or storage refusing to keep it) leaves
			// the card's list, so a retry after a partial send keeps where the first part went.
			const raw = localStorage.getItem(key);
			const read = raw === null ? null : JSON.parse(raw);
			if (Array.isArray(read)) stored = read.filter((id): id is string => typeof id === 'string');
		} catch {
			// No storage: the list this card holds stands in for it.
		}
		const next = [...new Set([...conversationIds, ...stored])].slice(0, SEND_TASK_RECENT_MAX);
		// The card's own list only for its own user and organization.
		if (key === this.recentKey()) this.recentIds.set(next);
		try {
			localStorage.setItem(key, JSON.stringify(next));
		} catch {
			// No storage: the list is only this card's.
		}
	}

	/**
	 * My conversations, the public channels, the people (for the titles and to write to) and the task's summary; a
	 * failed list of mine offers to try again, while channels that cannot be listed are only left out.
	 */
	protected load(): void {
		const user = this.store.user as (IUser & { employee?: { id?: string }; employeeId?: string }) | null;
		const organization = this.store.selectedOrganization as IOrganization | null;
		const tenantId = organization?.tenantId ?? user?.tenantId ?? null;
		this.loading.set(true);
		this.loadFailed.set(false);
		forkJoin({
			list: this.api.listMine().pipe(catchError(() => of(null))),
			open: this.api.browse().pipe(catchError(() => of([] as IChatConversationWithState[]))),
			people: organization?.id && tenantId ? this.peopleService.people(organization.id, tenantId) : of(EMPTY_PEOPLE),
			summary: this.taskId ? this.tasks.summary(this.taskId) : of(null)
		})
			.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe(({ list, open, people, summary }) => {
				this.people.set(people);
				this.summary.set(summary ?? null);
				this.openChannels.set(open ?? []);
				this.loading.set(false);
				if (!list) {
					this.loadFailed.set(true);
					return;
				}
				this.conversations.set(list.conversations);
			});
	}

	protected titleOf(conversation: IChatConversationWithState): string {
		return conversationTitle(conversation, this.people().byEmployee, this.meEmployeeId, this.translate.instant('CHAT.UNNAMED'));
	}

	private conversationChoice(conversation: IChatConversationWithState, kind: 'conversation' | 'joinable'): SendTaskChoice {
		const icon =
			conversation.kind === ChatConversationKindEnum.CHANNEL
				? conversation.visibility === ChatVisibilityEnum.PRIVATE
					? 'lock-outline'
					: 'hash-outline'
				: conversation.kind === ChatConversationKindEnum.GROUP
					? 'people-outline'
					: 'person-outline';
		// A direct conversation is the other person's: shown with their picture.
		const other =
			conversation.kind === ChatConversationKindEnum.DIRECT
				? (conversation.members ?? []).find((member) => String(member.employeeId) !== this.meEmployeeId)
				: undefined;
		const person = other ? this.people().byEmployee.get(String(other.employeeId)) : undefined;
		return { kind, id: String(conversation.id), title: this.titleOf(conversation), icon, conversation, ...(person ? { person } : {}) };
	}

	protected indexOf(row: SendTaskChoice): number {
		return this.rowIndex().get(row) ?? -1;
	}

	/** The first row of a choice, under Recent when it is listed there, or -1. */
	private firstRowOf(id: string): number {
		return this.rows().findIndex((row) => row.id === id);
	}

	protected isPicked(id: string): boolean {
		return this.pickedIds().has(id);
	}

	/** Opens the dropdown on the first pick (or the first row), the keyboard in its search. */
	protected openList(): void {
		// While a send is under way, the picks are the ones it took.
		if (this.busy()) return;
		if (!this.listOpen()) {
			const [first] = this.selectedIds();
			this.highlighted.set(first ? Math.max(this.firstRowOf(first), 0) : 0);
			this.listOpen.set(true);
		}
		setTimeout(() => this.search()?.nativeElement.focus());
	}

	private closeList(): void {
		this.listOpen.set(false);
		this.query.set('');
	}

	/** Typing searches, in the open dropdown, from its first row. */
	protected onQuery(value: string): void {
		if (this.busy()) return;
		this.query.set(value);
		this.highlighted.set(0);
		this.listOpen.set(true);
	}

	/** ↑ ↓ move through the rows, Enter picks or drops one, Escape and Tab close the dropdown. */
	protected onSearchKey(event: KeyboardEvent): void {
		const count = this.rows().length;
		switch (event.key) {
			case 'ArrowDown':
			case 'ArrowUp': {
				event.preventDefault();
				if (!this.listOpen()) {
					this.openList();
					return;
				}
				if (!count) return;
				const step = event.key === 'ArrowDown' ? 1 : -1;
				this.highlighted.set((this.highlighted() + step + count) % count);
				this.scrollToHighlighted();
				return;
			}
			case 'Enter': {
				if (!this.listOpen()) return;
				event.preventDefault();
				const row = this.rows()[this.highlighted()];
				if (row) this.pick(row.id);
				return;
			}
			case 'Escape':
				// The dropdown closes first; the card stays open, the keyboard in the composer once something is picked.
				if (this.listOpen()) {
					event.preventDefault();
					this.finish();
				}
				return;
			case 'Tab':
				if (this.listOpen()) this.closeList();
				return;
		}
	}

	private scrollToHighlighted(): void {
		setTimeout(() =>
			this.picker()
				?.nativeElement.querySelector(`#send-task-choice-${this.highlighted()}`)
				?.scrollIntoView({ block: 'nearest' })
		);
	}

	/** A click outside the box and its dropdown closes the dropdown. */
	private onDocumentClick(event: MouseEvent): void {
		if (!this.listOpen()) return;
		const picker = this.picker()?.nativeElement;
		// The path as the click went: the pick's button that opened the dropdown is gone from the page by now.
		if (picker && !event.composedPath().includes(picker)) this.closeList();
	}

	/** Done (or the box's arrow): the dropdown closes, and the keyboard goes to the composer once something is picked. */
	protected finish(): void {
		this.closeList();
		if (this.targets().length) setTimeout(() => this.composer()?.focus());
	}

	/**
	 * A row picked, or dropped when it was picked: the dropdown stays open for more, the search cleared so every
	 * choice shows again, the arrow keys still on that row.
	 */
	protected pick(id: string): void {
		// While a send is under way, the picks are the ones it took: a pick added now would be dropped by its end.
		if (this.busy()) return;
		this.selectedIds.update((ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]));
		this.query.set('');
		this.highlighted.set(Math.max(this.firstRowOf(id), 0));
		setTimeout(() => this.search()?.nativeElement.focus());
	}

	/** Escape closes the card, unless the composer used it to close one of its own lists (emoji, mentions). */
	protected onEscape(event: Event): void {
		if (event.defaultPrevented) return;
		this.ref.close(null);
	}

	/**
	 * The conversation the pick stands for: mine as it is; a public channel once joined; a person's direct
	 * conversation, found or started.
	 */
	private conversationOf(target: SendTaskChoice): Observable<string> {
		const known = this.resolved.get(target.id);
		if (known) return of(known);
		// The person first: the other two share one member of the union, which a check of one kind does not narrow away.
		const found =
			target.kind === 'person'
				? this.api.direct([target.person.employeeId]).pipe(map(({ conversation }) => String(conversation.id)))
				: target.kind === 'joinable'
					? this.api.join(target.conversation.id).pipe(map(({ conversation }) => String(conversation.id)))
					: of(String(target.conversation.id));
		return found.pipe(tap((conversationId) => this.resolved.set(target.id, conversationId)));
	}

	/**
	 * The message to one pick, under its own idempotency key; answers the conversation it went to. A step that would
	 * leave out of the scope the send began in (`inScope`) is not taken: the pick ends without an answer.
	 */
	private sendTo(
		target: SendTaskChoice,
		body: string,
		mentionEmployeeIds: string[],
		attachmentIds: string[],
		inScope: () => boolean
	): Observable<string> {
		const key = `${body}|${attachmentIds.join(',')}`;
		let attempt = this.attempts.get(target.id);
		if (attempt?.key !== key) {
			attempt = { key, nonce: newNonce() };
			this.attempts.set(target.id, attempt);
		}
		const { nonce } = attempt;
		return defer(() => (inScope() ? this.conversationOf(target) : EMPTY)).pipe(
			switchMap((conversationId) =>
				!inScope()
					? EMPTY
					: this.api
							.send(conversationId, {
								body,
								nonce,
								taskId: this.taskId,
								mentionEmployeeIds,
								...(attachmentIds.length ? { attachmentIds } : {})
							})
							.pipe(map(() => conversationId))
			)
		);
	}

	/**
	 * What the composer submitted — its text, mentions and files — goes with the task's card to every pick, one after
	 * the other, the assignees mentioned first when asked. When all went, the card closes. When some did not, those
	 * that went leave the picks and the note stays, so sending again tries only the others.
	 */
	protected send(submission: ComposerSubmission): void {
		const targets = this.targets();
		if (!targets.length || this.busy() || !this.taskId) return;
		const assigneeIds = this.mentionAssignees() ? this.assignees().map((person) => person.employeeId) : [];
		// Files alone still say which task they go with.
		const note = sendToChatBody(submission.body, this.summary());
		const body = assigneeIds.length ? `${assigneeIds.map((id) => `<@${id}>`).join(' ')} ${note}` : note;
		// The composer held the note to the limit without the mentions added here: the whole message is checked again,
		// so a note at the limit is not refused by every pick. The note stays in the composer, to be shortened. The
		// composer is held busy for a moment, as a refused send holds it: its files are drafts again, not sent ones.
		if (body.length > CHAT_MESSAGE_MAX_LENGTH) {
			this.busy.set(true);
			setTimeout(() => {
				this.busy.set(false);
				this.error.set(this.translate.instant('CHAT.TASKS.TOO_LONG_WITH_MENTIONS', { max: CHAT_MESSAGE_MAX_LENGTH }));
			});
			return;
		}
		const mentionEmployeeIds = [...new Set([...submission.mentionEmployeeIds, ...assigneeIds])];
		const { attachmentIds } = submission;
		const failed: SendTaskChoice[] = [];
		let lastError: unknown = null;
		// The user and organization the send was made in, whatever the header shows when it ends. Every request carries
		// the organization selected when it leaves, so none leaves once another is selected: the send ends there, as the
		// docked window's requests end with their scope, and the picks not reached yet are not sent.
		const recentKey = this.recentKey();
		// Once another user or organization is selected the send stays stopped, even when the first is selected again:
		// every change is watched while it runs, so one that comes and goes during a request is not missed.
		let left = !recentKey;
		const scopeWatch = this.availability.scope$.pipe(skip(1)).subscribe(() => (left = true));
		const inScope = () => {
			if (!left && this.recentKey() !== recentKey) left = true;
			return !left;
		};
		this.busy.set(true);
		this.error.set(null);
		this.closeList();
		// The send outlives the card: closed meanwhile (the page left, another task opened), it still goes to every pick
		// it took, and the chat's lists and the recent conversations still learn where it went.
		from(targets)
			.pipe(
				concatMap((target) =>
					this.sendTo(target, body, mentionEmployeeIds, attachmentIds, inScope).pipe(
						map((conversationId) => ({ target, conversationId })),
						catchError((error) => {
							failed.push(target);
							lastError = error;
							return EMPTY;
						})
					)
				),
				toArray()
			)
			.subscribe((sent) => {
				const inScopeAtEnd = inScope();
				scopeWatch.unsubscribe();
				const sentIds = new Set(sent.map(({ target }) => target.id));
				// The picks the send never reached: another user or organization was selected first.
				const stopped = targets.filter((target) => !sentIds.has(target.id) && !failed.includes(target));
				// Sent, or a channel joined or a conversation started before a send failed: the chat's lists learn of it —
				// only in the scope they belong to, not the one selected since.
				if (inScopeAtEnd && (sent.length || failed.some((target) => target.kind !== 'conversation' && this.resolved.has(target.id)))) {
					this.api.notifyChanged();
				}
				this.rememberRecent(
					sent.map(({ conversationId }) => conversationId),
					recentKey
				);
				// Closed meanwhile: nothing left on screen to answer.
				if (this.destroyed) return;
				const names = (rows: readonly SendTaskChoice[]) => rows.map((row) => row.title).join(', ');
				const unsent = [...failed, ...stopped];
				if (!unsent.length) {
					this.ref.close({
						conversationId: sent[0].conversationId,
						title: names(sent.map(({ target }) => target))
					} satisfies SendTaskToChatResult);
					return;
				}
				this.selectedIds.set(unsent.map((target) => target.id));
				this.busy.set(false);
				this.error.set(
					sent.length
						? this.translate.instant('CHAT.TASKS.SENT_PARTLY', { done: names(sent.map(({ target }) => target)), failed: names(unsent) })
						: (apiErrorMessage(lastError) ?? this.translate.instant('CHAT.DIALOG.FAILED'))
				);
			});
	}
}
