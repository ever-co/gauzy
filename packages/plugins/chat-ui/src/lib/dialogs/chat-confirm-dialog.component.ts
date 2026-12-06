import { AfterViewInit, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, inject, Injectable, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DatePipe } from '@angular/common';
import { NbButtonModule, NbCardModule, NbDialogRef, NbDialogService, NbIconModule, NbSpinnerModule } from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ChatMessageKindEnum, IChatMessageWithRelations } from '@gauzy/contracts';
import { apiErrorMessage, ChatPerson, plainBody } from '../chat-ui.helpers';
import { ChatPeople } from '../services/chat-people.service';
import { PersonAvatarComponent } from '../components/person-avatar/person-avatar.component';

/** A line under the question: what else the action does (a translation key, its values, an icon). */
export interface ChatConfirmNote {
	icon: string;
	key: string;
	params?: Record<string, unknown>;
}

/** The thing the action is about, shown as the conversation shows it: who wrote it, when, and its text. */
export interface ChatConfirmPreview {
	person: ChatPerson | null;
	name: string;
	at: Date | string | null;
	text: string;
}

/** What a confirmation asks: its title, its text and the confirming button's label (translation keys). */
export interface ChatConfirmContext {
	title: string;
	text: string;
	confirm: string;
	/** Whether the action destroys something: the confirming button is drawn as a danger. */
	danger?: boolean;
	preview?: ChatConfirmPreview | null;
	notes?: ChatConfirmNote[];
	/**
	 * The action itself, run from the dialog: it stays open while it runs, says why when it fails (so it can be tried
	 * again), and closes confirmed once it is done. Without it, the dialog only answers.
	 */
	run?: () => Observable<unknown>;
	/** What the dialog says when the action fails without the platform saying why (a translation key). */
	failed?: string;
}

/** A confirmation in the app's dialog, in place of the browser's: closes with true when confirmed (and done). */
@Component({
	selector: 'ngx-chat-confirm-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	// Escape closes it as Nebular's would (on keyup), but not while the action runs: see `ChatConfirm.ask`.
	host: { '(document:keyup.escape)': 'dismiss()' },
	imports: [DatePipe, NbButtonModule, NbCardModule, NbIconModule, NbSpinnerModule, PersonAvatarComponent, TranslatePipe],
	template: `
		<nb-card class="dialog" data-test="chat-confirm-dialog">
			<nb-card-header>{{ context.title | translate }}</nb-card-header>
			<nb-card-body>
				<p class="text">{{ context.text | translate }}</p>
				@if (context.preview; as preview) {
					<div class="preview" data-test="chat-confirm-preview">
						<ngx-chat-person-avatar [person]="preview.person" [fallbackName]="preview.name" size="small" [presence]="false"></ngx-chat-person-avatar>
						<div class="preview-body">
							<div class="preview-head">
								<span class="preview-name">{{ preview.name }}</span>
								@if (preview.at) {
									<span class="preview-time">{{ preview.at | date: 'MMM d, h:mm a' }}</span>
								}
							</div>
							@if (preview.text) {
								<p class="preview-text">{{ preview.text }}</p>
							}
						</div>
					</div>
				}
				@if (context.notes?.length) {
					<ul class="notes" data-test="chat-confirm-notes">
						@for (note of context.notes; track note.key) {
							<li class="note">
								<nb-icon [icon]="note.icon"></nb-icon>
								<span>{{ note.key | translate: note.params }}</span>
							</li>
						}
					</ul>
				}
				@if (error(); as message) {
					<p class="error" role="alert" data-test="chat-confirm-error">{{ message }}</p>
				}
			</nb-card-body>
			<nb-card-footer class="footer">
				<button nbButton ghost size="small" type="button" data-test="chat-confirm-cancel" [disabled]="busy()" (click)="ref.close(false)">
					{{ 'CHAT.DIALOG.CANCEL' | translate }}
				</button>
				<button
					#confirmButton
					nbButton
					size="small"
					type="button"
					data-test="chat-confirm-ok"
					[status]="context.danger ? 'danger' : 'primary'"
					[disabled]="busy()"
					[nbSpinner]="busy()"
					nbSpinnerSize="tiny"
					(click)="confirm()"
				>
					{{ context.confirm | translate }}
				</button>
			</nb-card-footer>
		</nb-card>
	`,
	styles: [
		`
			.dialog {
				width: min(26rem, 92vw);
				margin: 0;
			}
			.text {
				margin: 0;
				font-size: 0.875rem;
				opacity: 0.8;
			}
			.preview {
				display: flex;
				gap: 0.625rem;
				margin-top: 0.875rem;
				padding: 0.625rem 0.75rem;
				border: 1px solid var(--border-basic-color-3, rgba(127, 127, 127, 0.25));
				border-radius: var(--border-radius);
				background: var(--background-basic-color-2, transparent);
			}
			.preview-body {
				display: flex;
				flex-direction: column;
				gap: 0.125rem;
				min-width: 0;
			}
			.preview-head {
				display: flex;
				align-items: baseline;
				gap: 0.5rem;
				min-width: 0;
			}
			.preview-name {
				overflow: hidden;
				text-overflow: ellipsis;
				white-space: nowrap;
				font-size: 0.8125rem;
				font-weight: 600;
			}
			.preview-time {
				flex: 0 0 auto;
				color: var(--text-hint-color);
				font-size: 0.6875rem;
			}
			.preview-text {
				display: -webkit-box;
				margin: 0;
				overflow: hidden;
				-webkit-box-orient: vertical;
				-webkit-line-clamp: 3;
				overflow-wrap: anywhere;
				font-size: 0.8125rem;
				line-height: 1.4;
			}
			.notes {
				display: flex;
				flex-direction: column;
				gap: 0.375rem;
				margin: 0.75rem 0 0;
				padding: 0;
				list-style: none;
			}
			.note {
				display: flex;
				align-items: flex-start;
				gap: 0.5rem;
				color: var(--text-hint-color);
				font-size: 0.75rem;
				line-height: 1rem;
			}
			.note nb-icon {
				flex: 0 0 auto;
				width: 1rem;
				height: 1rem;
			}
			.error {
				margin: 0.75rem 0 0;
				color: var(--color-danger-default);
				font-size: 0.8125rem;
			}
			.footer {
				display: flex;
				justify-content: flex-end;
				gap: 0.5rem;
			}
		`
	]
})
export class ChatConfirmDialogComponent implements AfterViewInit {
	readonly ref = inject<NbDialogRef<ChatConfirmDialogComponent>>(NbDialogRef);
	private readonly translate = inject(TranslateService);
	private readonly destroyRef = inject(DestroyRef);
	// Read as the element: the reference alone names the button component on it.
	private readonly confirmButton = viewChild('confirmButton', { read: ElementRef<HTMLButtonElement> });

	/** Set by `NbDialogService.open(…, { context })`. */
	context: ChatConfirmContext = { title: '', text: '', confirm: '' };

	protected readonly busy = signal(false);
	protected readonly error = signal<string | null>(null);

	constructor() {
		// A click beside the dialog closes it as Nebular's would, but not while the action runs.
		this.ref.onBackdropClick?.pipe(takeUntilDestroyed()).subscribe(() => this.dismiss());
	}

	/** The confirming button takes the focus: Enter confirms, Escape cancels. */
	ngAfterViewInit(): void {
		this.confirmButton()?.nativeElement.focus();
	}

	/**
	 * Closes the dialog unconfirmed, unless its action is running: closing then would drop the request's answer, and a
	 * deletion the server made would not show until the next refresh.
	 */
	protected dismiss(): void {
		if (!this.busy()) this.ref.close(false);
	}

	protected confirm(): void {
		const run = this.context.run;
		if (!run) {
			this.ref.close(true);
			return;
		}
		if (this.busy()) return;
		this.busy.set(true);
		this.error.set(null);
		run()
			.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe({
				next: () => this.ref.close(true),
				error: (error) => {
					this.busy.set(false);
					this.error.set(apiErrorMessage(error) ?? this.translate.instant(this.context.failed ?? 'CHAT.ERROR'));
				}
			});
	}
}

/** Asks for a confirmation in the app's dialog: true when confirmed (and its action done), false otherwise. */
@Injectable({ providedIn: 'root' })
export class ChatConfirm {
	private readonly dialog = inject(NbDialogService);

	ask(context: ChatConfirmContext): Observable<boolean> {
		return this.dialog
			// Escape and a click beside it are the dialog's own to handle: it ignores them while its action runs.
			.open(ChatConfirmDialogComponent, { context: { context }, autoFocus: false, closeOnEsc: false, closeOnBackdropClick: false })
			.onClose.pipe(map((confirmed) => confirmed === true));
	}
}

/** The longest text a message's preview shows (the dialog clamps it to three lines). */
const PREVIEW_MAX = 300;

/**
 * The confirmation a message's deletion asks: the message as the conversation shows it, and what its deletion does
 * besides — its replies stay in the thread, its files and task cards no longer show (the tasks stay), it leaves the
 * pinned messages. `remove` deletes it, from the dialog.
 */
export function deleteMessageConfirm(
	message: IChatMessageWithRelations,
	people: ChatPeople,
	conversationNames: ReadonlyMap<string, string>,
	remove: () => Observable<unknown>
): ChatConfirmContext {
	const person =
		(message.authorEmployeeId ? people.byEmployee.get(String(message.authorEmployeeId)) : undefined) ??
		(message.authorUserId ? people.byUser.get(String(message.authorUserId)) : undefined) ??
		null;
	const name = message.kind === ChatMessageKindEnum.APP ? (message.appName ?? 'App') : (person?.name ?? '…');
	const files = (message.attachmentNames ?? '')
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => !!line);
	const body = plainBody(message.body ?? '', people.byEmployee, conversationNames).replace(/\s+/g, ' ').trim();
	const text = body || files.join(', ');

	const notes: ChatConfirmNote[] = [];
	const count = (value: number | null | undefined) => (typeof value === 'number' && value > 0 ? value : 0);
	const replies = message.threadRootId ? 0 : count(message.replyCount);
	if (replies) notes.push({ icon: 'message-square-outline', key: replies === 1 ? 'CHAT.MESSAGE.DELETE_REPLIES_ONE' : 'CHAT.MESSAGE.DELETE_REPLIES_MANY', params: { count: replies } });
	const attachments = count(message.attachmentIds?.length);
	if (attachments) notes.push({ icon: 'attach-outline', key: attachments === 1 ? 'CHAT.MESSAGE.DELETE_FILES_ONE' : 'CHAT.MESSAGE.DELETE_FILES_MANY', params: { count: attachments } });
	const tasks = count(message.taskReferences?.length);
	if (tasks) notes.push({ icon: 'checkmark-square-2-outline', key: tasks === 1 ? 'CHAT.MESSAGE.DELETE_TASKS_ONE' : 'CHAT.MESSAGE.DELETE_TASKS_MANY', params: { count: tasks } });
	if (message.pinnedAt) notes.push({ icon: 'pin-outline', key: 'CHAT.MESSAGE.DELETE_PINNED' });

	return {
		title: 'CHAT.MESSAGE.DELETE_TITLE',
		text: 'CHAT.MESSAGE.DELETE_CONFIRM',
		confirm: 'CHAT.MESSAGE.DELETE',
		danger: true,
		preview: { person, name, at: message.createdAt ?? null, text: text.length > PREVIEW_MAX ? `${text.slice(0, PREVIEW_MAX - 1).trimEnd()}…` : text },
		notes,
		run: remove,
		failed: 'CHAT.MESSAGE.DELETE_FAILED'
	};
}
