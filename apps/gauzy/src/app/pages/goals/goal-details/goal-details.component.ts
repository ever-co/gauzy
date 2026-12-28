import {
	Component,
	OnInit,
	OnChanges,
	type SimpleChanges,
	ChangeDetectionStrategy,
	ViewChild,
	Input,
	Output,
	EventEmitter,
	HostBinding,
	Optional
} from '@angular/core';
import { FormControl } from '@angular/forms';
import { BaseEntityEnum, IComment, ID, IGoal, IKeyResult, IKeyResultUpdate, PermissionsEnum } from '@gauzy/contracts';
import { NbDialogRef, NbDialogService, NbTabComponent, NbTabsetComponent } from '@nebular/theme';
import { firstValueFrom } from 'rxjs';
import { CommentService, EmployeesService, GoalService, Store } from '@gauzy/ui-core/core';
import { TranslationBaseComponent } from '@gauzy/ui-core/i18n';
import { TranslateService } from '@ngx-translate/core';
import { ToastrService } from '@gauzy/ui-core/core';
import { GoalDeleteConfirmComponent } from '../delete-confirm/delete-confirm.component';
import { goalOwnerUser } from '../goal-owner-user';
import { KeyResultUpdateComponent } from '../keyresult-update/keyresult-update.component';
import { KeyResultDetailsComponent } from '../keyresult-details/keyresult-details.component';

let nextActivityId = 0;

/**
 * What the embedded details report: the objective deleted, or one of its key results changed. `goalId` names
 * the objective it happened to, which by then may no longer be the one shown.
 */
export interface IGoalDetailsChange {
	change: 'deleted' | 'updated';
	goalId: ID;
}

/** A top-level comment with the replies posted under it. */
export interface ICommentThread {
	comment: IComment;
	replies: IComment[];
}

@Component({
    selector: 'ga-goal-details',
    templateUrl: './goal-details.component.html',
    styleUrls: ['./goal-details.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class GoalDetailsComponent extends TranslationBaseComponent implements OnInit, OnChanges {
	@Input() goal: IGoal;
	/**
	 * Shown in the Goals page's side column instead of a dialog. There is no dialog to close there, so closing and
	 * deleting are emitted (`closed`, `changed`) for the page to act on.
	 */
	@Input() @HostBinding('class.embedded') embedded = false;
	/**
	 * Shows the objective without its write actions — Edit, Delete, "Add new key result" — and opens its key results
	 * the same way: set where the objective may only be read, such as on an archived project's page.
	 */
	@Input() readOnly = false;
	@Output() readonly closed = new EventEmitter<void>();
	/**
	 * Embedded only: `deleted` once an objective is deleted, `updated` once one of its key results changed, each
	 * with that objective's id.
	 */
	@Output() readonly changed = new EventEmitter<IGoalDetailsChange>();
	/** Embedded only: the header's Edit, for the page's own objective dialog. */
	@Output() readonly editGoal = new EventEmitter<void>();
	/** Embedded only: Key results' "Add new key result", for the page's own key-result dialog. */
	@Output() readonly addKeyResult = new EventEmitter<void>();
	/** Embedded only: which list the Activity section shows. */
	activityTab: 'comments' | 'updates' = 'comments';
	/** The Activity tabs, in their on-screen order (the arrow keys follow it). */
	readonly activityTabs = ['comments', 'updates'] as const;
	/** Prefix of the Activity tabs' and panels' ids, unique per instance. */
	readonly activityId = `goal-activity-${++nextActivityId}`;
	src: string;
	ownerName: string;
	updates: Array<IKeyResultUpdate> = [];
	comments: IComment[] = [];
	/** The comments as threads: each top-level comment with its replies, oldest first. */
	threads: ICommentThread[] = [];
	readonly commentControl = new FormControl<string>('', { nonNullable: true });
	postingComment = false;
	/** The thread whose replies and reply box are shown; one at a time. */
	openThreadId: ID | null = null;
	readonly replyControl = new FormControl<string>('', { nonNullable: true });
	postingReply = false;
	/** The comment showing its inline "Delete this comment?" confirmation; one at a time. */
	confirmingDeleteId: ID | null = null;
	deletingComment = false;
	/** The last read of the comments failed: the tab shows a retry instead of an empty or stale list. */
	commentsLoadError = false;
	loadingComments = false;
	/** Numbers each read of the comments, so only the latest one is applied. */
	private commentsLoadId = 0;
	/** `timeAgo`'s formatter, rebuilt only when the language changes. */
	private relativeTimeFormat: { lang: string; format: Intl.RelativeTimeFormat } | null = null;
	/** Set once `ngOnInit` has read the first objective; later `goal` inputs are read by `ngOnChanges`. */
	private initialized = false;

	@ViewChild(NbTabsetComponent) tabset: NbTabsetComponent;
	@ViewChild('commentsTab') commentsTab: NbTabComponent;

	constructor(
		// Absent when the details are embedded in the Goals page rather than opened as a dialog.
		@Optional() private readonly dialogRef: NbDialogRef<GoalDetailsComponent>,
		private readonly employeeService: EmployeesService,
		private readonly dialogService: NbDialogService,
		private readonly goalService: GoalService,
		private readonly commentService: CommentService,
		private readonly store: Store,
		private readonly toastrService: ToastrService,
		public readonly translateService: TranslateService
	) {
		super(translateService);
	}

	async ngOnInit() {
		this.initialized = true;
		await this.readGoal(true);
	}

	/**
	 * Embedded, the page hands in a fresh `goal` after every re-read and when another objective is picked. The
	 * same objective re-read keeps its comments and any open thread or draft; another objective starts clean.
	 */
	ngOnChanges(changes: SimpleChanges) {
		const change = changes['goal'];
		if (!this.initialized || !change || change.firstChange || !this.goal) {
			return;
		}
		const sameGoal = change.previousValue?.id === this.goal.id;
		if (!sameGoal) {
			this.comments = [];
			this.threads = [];
			this.openThreadId = null;
			this.confirmingDeleteId = null;
			this.commentsLoadError = false;
			this.commentControl.reset();
			this.replyControl.reset();
		}
		this.readGoal(!sameGoal);
	}

	/**
	 * The page of the objective's owner — its employee, else its team, else its organization, as `readGoal` names
	 * it — or `null` when the user may not open that page (the permission its route asks for).
	 */
	get ownerLink(): string | null {
		const { ownerEmployee, organization, ownerTeam } = this.goal;
		if (ownerEmployee) {
			return this.store.hasPermission(PermissionsEnum.ORG_EMPLOYEES_VIEW)
				? `/pages/employees/view/${ownerEmployee.id}`
				: null;
		}
		if (ownerTeam) {
			return this.store.hasAnyPermission(PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_TEAM_VIEW)
				? `/pages/organization/teams/view/${ownerTeam.id}`
				: null;
		}
		return organization && this.store.hasPermission(PermissionsEnum.ALL_ORG_EDIT)
			? `/pages/organizations/edit/${organization.id}`
			: null;
	}

	/** The owner shown in the header, the updates of every key result and, when asked, the comments. */
	private async readGoal(withComments: boolean) {
		const goal = this.goal;
		this.updates = (goal.keyResults ?? []).flatMap((keyResult) => keyResult.updates ?? []);
		const comments = withComments ? this.loadComments() : Promise.resolve(true);

		if (!!goal.ownerEmployee) {
			// Until the owner is read, the last objective's must not be named where `ownerLink` opens this one's.
			if (!goal.ownerEmployee.user) {
				this.src = undefined;
				this.ownerName = undefined;
			}
			// The Goals page reads the owner's user with the objective; the request is only for a goal without it.
			const user = goal.ownerEmployee.user ?? (await goalOwnerUser(goal.ownerEmployee, this.employeeService));
			// Another objective was picked while the owner was read: its own read sets the header.
			if (this.goal !== goal) {
				return;
			}
			this.src = user?.imageUrl;
			this.ownerName = user?.name;
		} else if (!!goal.ownerTeam) {
			// Ahead of the organization, which every objective carries, whoever owns it.
			this.ownerName = goal.ownerTeam.name;
			this.src = undefined;
		} else {
			this.ownerName = goal.organization?.name;
			this.src = goal.organization?.imageUrl;
		}

		await comments;
	}

	/**
	 * Reads the objective's comments, oldest first. Resolves `false` when the read failed: the tab then shows a
	 * retry rather than "No Comments yet" or a stale list, so a write followed by a failed refresh is told apart
	 * from a write that is on screen.
	 *
	 * A comment and a reply can post at once, each refreshing the list, so reads may finish out of order: only
	 * the latest read applies its list, error and loading state, and an older one finishing later is dropped.
	 */
	async loadComments(): Promise<boolean> {
		const loadId = ++this.commentsLoadId;
		this.loadingComments = true;
		try {
			const { items } = await this.commentService.getAll(BaseEntityEnum.Goal, this.goal.id, this.commentScope());
			if (loadId === this.commentsLoadId) {
				this.comments = items;
				this.threads = this.buildThreads(items);
				this.commentsLoadError = false;
			}
			return true;
		} catch (error) {
			console.log('Error while loading objective comments', error);
			if (loadId === this.commentsLoadId) {
				this.commentsLoadError = true;
			}
			return false;
		} finally {
			if (loadId === this.commentsLoadId) {
				this.loadingComments = false;
			}
		}
	}

	/** Posts the comment box's text on this objective, then shows it in the Comments tab. */
	async addComment() {
		const comment = this.commentControl.value.trim();
		if (!comment || this.postingComment) {
			return;
		}
		this.postingComment = true;
		// Embedded, another objective can be picked while this posts: the box and tab then belong to it, so a
		// finishing post must not clear its draft or switch its tab.
		const goalId = this.goal.id;
		if ((await this.postComment(comment)) && this.goal?.id === goalId) {
			// The box stays editable while posting: clear it only if it still holds what was sent.
			if (this.commentControl.value.trim() === comment) {
				this.commentControl.reset();
			}
			this.tabset?.selectTab(this.commentsTab);
			this.activityTab = 'comments';
		}
		this.postingComment = false;
	}

	/**
	 * The Activity tabs' keyboard: Left / Right move to the previous / next tab (mirrored right-to-left) and
	 * Home / End to the first / last, opening the tab reached and moving focus to it. Other keys are left alone.
	 */
	onActivityTabKeydown(event: KeyboardEvent): void {
		const tablist = event.currentTarget as HTMLElement;
		const count = this.activityTabs.length;
		const index = this.activityTabs.indexOf(this.activityTab);
		const rtl = getComputedStyle(tablist).direction === 'rtl';
		let next: number;
		switch (event.key) {
			case 'ArrowRight':
				next = (index + (rtl ? count - 1 : 1)) % count;
				break;
			case 'ArrowLeft':
				next = (index + (rtl ? 1 : count - 1)) % count;
				break;
			case 'Home':
				next = 0;
				break;
			case 'End':
				next = count - 1;
				break;
			default:
				return;
		}
		event.preventDefault();
		this.activityTab = this.activityTabs[next];
		tablist.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
	}

	/** Opens a thread's replies and reply box, or closes them when it is already open. */
	toggleThread(thread: ICommentThread) {
		this.openThreadId = this.openThreadId === thread.comment.id ? null : thread.comment.id;
		this.replyControl.reset();
	}

	/**
	 * Opens the thread and focuses its reply box once it renders — focusing also scrolls the box into view
	 * inside the tab's fixed-height panel.
	 */
	replyTo(thread: ICommentThread) {
		if (this.openThreadId !== thread.comment.id) {
			this.openThreadId = thread.comment.id;
			this.replyControl.reset();
		}
		setTimeout(() => document.getElementById(`reply-${thread.comment.id}`)?.focus());
	}

	/** Posts the reply box's text as a reply to the thread's comment; the thread stays open to show it. */
	async addReply(thread: ICommentThread) {
		const comment = this.replyControl.value.trim();
		if (!comment || this.postingReply) {
			return;
		}
		this.postingReply = true;
		// The reply box is shared by every thread: clear it only if the user is still in this thread and has
		// not typed something else meanwhile, so a finishing reply never erases another thread's draft.
		if (
			(await this.postComment(comment, thread.comment.id)) &&
			this.openThreadId === thread.comment.id &&
			this.replyControl.value.trim() === comment
		) {
			this.replyControl.reset();
		}
		this.postingReply = false;
	}

	/**
	 * Whether the current user may delete the comment, on the server's terms (`CommentService.assertMayManage`):
	 * a CHANGE_SELECTED_EMPLOYEE holder may delete any; anyone else only their own — by author when they have an
	 * employee record, by `createdByUserId` when they do not.
	 */
	canDelete(comment: IComment): boolean {
		if (this.store.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)) {
			return true;
		}
		const user = this.store.user;
		if (!user) {
			return false;
		}
		const employeeId = user.employee?.id ?? user.employeeId;
		return employeeId ? comment.employeeId === employeeId : comment.createdByUserId === user.id;
	}

	/**
	 * Deletes a comment once its inline confirmation is accepted (the trash icon sets `confirmingDeleteId`).
	 * Its replies are kept: the database unlinks them (`SET NULL`), so they show as comments of their own.
	 */
	async deleteComment(comment: IComment) {
		if (this.deletingComment) {
			return;
		}
		this.deletingComment = true;
		try {
			await this.commentService.delete(comment.id);
			if (this.openThreadId === comment.id) {
				this.openThreadId = null;
			}
			await this.loadComments();
			this.toastrService.success('GOALS_PAGE.COMMENT_THREAD.DELETED');
		} catch (error) {
			this.toastrService.danger(error?.error?.message ?? error?.message, this.getTranslation('TOASTR.TITLE.ERROR'));
		} finally {
			this.confirmingDeleteId = null;
			this.deletingComment = false;
		}
	}

	authorName(comment: IComment): string {
		return (
			comment.employee?.fullName ||
			comment.employee?.user?.name ||
			// Posted without an employee record (e.g. an administrator): the user who posted it.
			comment.createdByUser?.name ||
			this.getTranslation('GOALS_PAGE.COMMENT_THREAD.UNKNOWN_AUTHOR')
		);
	}

	authorInitials(comment: IComment): string {
		return this.initials(this.authorName(comment));
	}

	/** Up to two initials, for a person or team with no picture. */
	initials(name?: string): string {
		return (name ?? '')
			.trim()
			.split(/\s+/)
			.slice(0, 2)
			.map((word) => word.charAt(0).toUpperCase())
			.join('');
	}

	levelTitle(level?: string): string {
		return level ? this.getTranslation(`GOALS_PAGE.LEVELS.${level.toUpperCase()}`) : '';
	}

	/** A key result's status as its `KEY_RESULT_PAGE.UPDATE.STATUS` key; one never reported reads as None. */
	statusKey(status?: string): string {
		const key = (status || 'none').trim().toUpperCase().replace(/\s+/g, '_');
		return ['ON_TRACK', 'NEEDS_ATTENTION', 'OFF_TRACK', 'NONE'].includes(key) ? key : 'NONE';
	}

	/** How long ago, in the narrow form of the current language: "15d ago", "3h ago", "now". */
	timeAgo(date: Date | string): string {
		const seconds = Math.round((new Date(date).getTime() - Date.now()) / 1000);
		const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
			['year', 31536000],
			['month', 2592000],
			['week', 604800],
			['day', 86400],
			['hour', 3600],
			['minute', 60]
		];
		const format = this.relativeTimeFormatter();
		for (const [unit, size] of units) {
			if (Math.abs(seconds) >= size) {
				return format.format(Math.round(seconds / size), unit);
			}
		}
		return format.format(0, 'second');
	}

	/**
	 * `timeAgo` runs per comment on every change detection, so the formatter is kept and rebuilt only when the
	 * current language changes.
	 */
	private relativeTimeFormatter(): Intl.RelativeTimeFormat {
		const lang = this.translateService.getCurrentLang() || 'en';
		if (this.relativeTimeFormat?.lang !== lang) {
			this.relativeTimeFormat = {
				lang,
				format: new Intl.RelativeTimeFormat(lang, { numeric: 'auto', style: 'narrow' })
			};
		}
		return this.relativeTimeFormat.format;
	}

	/**
	 * Posts a comment on this objective, or a reply when `parentId` is given, then re-reads the list — the
	 * create response carries no author relation. Resolves `true` once the post is saved, whether or not the
	 * refresh after it succeeds (a failed refresh shows as the tab's retry), and `false` when the post failed.
	 */
	private async postComment(comment: string, parentId?: ID): Promise<boolean> {
		try {
			await this.commentService.create({
				comment,
				entity: BaseEntityEnum.Goal,
				entityId: this.goal.id,
				entityName: this.goal.name,
				...(parentId ? { parentId } : {}),
				...this.commentScope()
			});
			await this.loadComments();
			return true;
		} catch (error) {
			this.toastrService.danger(error?.error?.message ?? error?.message, this.getTranslation('TOASTR.TITLE.ERROR'));
			return false;
		}
	}

	/**
	 * Groups the flat list into threads. Replies are one level deep: a reply to a reply joins the thread of
	 * the comment at its root, and a reply whose parent is gone is shown as a comment of its own.
	 */
	private buildThreads(comments: IComment[]): ICommentThread[] {
		const byId = new Map(comments.map((comment) => [comment.id, comment]));
		const rootOf = (comment: IComment): IComment => {
			const seen = new Set<ID>();
			let current = comment;
			while (current.parentId && byId.has(current.parentId) && !seen.has(current.id)) {
				seen.add(current.id);
				current = byId.get(current.parentId);
			}
			return current;
		};
		const threads = new Map<ID, ICommentThread>();
		for (const comment of comments) {
			const root = rootOf(comment);
			if (!threads.has(root.id)) {
				threads.set(root.id, { comment: root, replies: [] });
			}
			if (root !== comment) {
				threads.get(root.id).replies.push(comment);
			}
		}
		return [...threads.values()];
	}

	private commentScope() {
		return { organizationId: this.goal.organizationId, tenantId: this.goal.tenantId };
	}

	async deleteGoal() {
		if (this.readOnly) {
			return;
		}
		const dialog = this.dialogService.open(GoalDeleteConfirmComponent, {
			context: {
				data: {
					title: this.getTranslation('GOALS_PAGE.DELETE_OBJECTIVE'),
					message: this.getTranslation('GOALS_PAGE.ARE_YOU_SURE')
				}
			},
			closeOnBackdropClick: true
		});
		const response = await firstValueFrom(dialog.onClose);
		if (!!response) {
			if (response === 'yes') {
				// Reported as deleted only once it is: on a failure the details stay open, to retry. The id is
				// taken now: embedded, another objective can be picked while the request is out.
				const goalId = this.goal.id;
				try {
					await this.goalService.delete(goalId);
				} catch (error) {
					this.toastrService.danger(
						error?.error?.message ?? error?.message,
						this.getTranslation('TOASTR.TITLE.ERROR')
					);
					return;
				}
				if (this.dialogRef) {
					this.dialogRef.close('deleted');
				} else {
					this.changed.emit({ change: 'deleted', goalId });
				}
			}
		}
	}

	calculateKeyResultWeight(weight) {
		const weightSum = this.goal.keyResults.reduce((a, b) => a + +b.weight, 0);
		return Math.round(+weight * (100 / weightSum));
	}

	/**
	 * Opens a key result's details.
	 *
	 * @param index Its position in this objective's `keyResults`, or `null` when it is not one of them — the
	 * Alignments tab opens the key result this objective hangs from, which belongs to another objective.
	 * @param selectedKeyResult The key result to show.
	 */
	async keyResultDetails(index: number | null, selectedKeyResult: IKeyResult) {
		const goalId = this.goal.id;
		const dialog = this.dialogService.open(KeyResultDetailsComponent, {
			hasScroll: true,
			context: {
				keyResult: selectedKeyResult,
				readOnly: this.readOnly
			},
			closeOnBackdropClick: false
		});
		const response = await firstValueFrom(dialog.onClose);
		if (!!response) {
			// `index !== null` in both branches, not a truthy test: `splice(null, 1)` dropped the first key
			// result whenever the Alignments tab deleted one, and `!!index` skipped the update for index 0 —
			// the first key result in the list was the one that never refreshed.
			if (response === 'deleted') {
				if (index !== null) {
					this.goal.keyResults.splice(index, 1);
				}
				this.toastrService.danger(
					this.getTranslation('TOASTR.MESSAGE.KEY_RESULT_DELETED'),
					this.getTranslation('TOASTR.TITLE.SUCCESS')
				);
			} else if (index !== null) {
				this.goal.keyResults[index] = response;
				this.goal.progress = this.calculateGoalProgress(this.goal.keyResults);
			}
			// Embedded, the page's list shows the same key results: it re-reads them and hands the goal back in.
			if (this.embedded) {
				this.changed.emit({ change: 'updated', goalId });
			}
		}
	}

	async keyResultUpdate(selectedKeyResult) {
		const dialog = this.dialogService.open(KeyResultUpdateComponent, {
			hasScroll: true,
			context: {
				keyResult: selectedKeyResult
			},
			closeOnBackdropClick: false
		});
		const response = await firstValueFrom(dialog.onClose);
		if (!!response) {
			// The dialog filed the update and the server applied it to the key result and this goal; only the
			// progress shown here is brought up to date (`PUT /key-results/:id` needs `GOALS_EDIT`).
			this.goal.progress = this.calculateGoalProgress(this.goal.keyResults);
		}
	}

	calculateGoalProgress(keyResults) {
		const progressTotal = keyResults.reduce((a: number, b: IKeyResult) => a + b.progress * +b.weight, 0);
		const weightTotal = keyResults.reduce((a, b) => a + +b.weight, 0);
		return Math.round(progressTotal / weightTotal);
	}

	closeDialog(isSaved: boolean) {
		if (!this.dialogRef) {
			this.closed.emit();
			return;
		}
		isSaved ? this.dialogRef.close(this.goal) : this.dialogRef.close();
	}
}
