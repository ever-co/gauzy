// The ui-core barrel boots half the app (and needs packages this spec does not): what the pane names from it is doubled.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	RealtimeSocketService: class RealtimeSocketService {}
}));
import { Component, CUSTOM_ELEMENTS_SCHEMA, input, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { By } from '@angular/platform-browser';
import { NbCheckboxModule, NbIconModule, NbSpinnerModule, NbThemeModule, NbTooltipModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { NEVER, of, Subject, throwError } from 'rxjs';
import { CHAT_EVENT_NAMES, IChatMessagesQuery, IChatMessageWithRelations } from '@gauzy/contracts';
import { ToastrService } from '@gauzy/ui-core/core';
import { ChatConfirm } from '../../dialogs/chat-confirm-dialog.component';
import { ChatCreateTaskFlow } from '../../dialogs/chat-task-dialogs.component';
import { ChatHint } from '../../services/chat-live';
import { ChatFilesStore } from '../../services/chat-files.store';
import { ChatLiveService } from '../../services/chat-live.service';
import { ChatTasksService } from '../../services/chat-tasks.service';
import { ChatUiService } from '../../services/chat-ui.service';
import { ThreadPaneComponent } from './thread-pane.component';

// Browsers have it, the test's one does not; the ids here need no escaping.
Object.defineProperty(globalThis, 'CSS', { value: { escape: (text: string) => text }, configurable: true });

/** A message row as the pane hands it over: which message, and whether it is the highlighted one. */
@Component({
	selector: 'ngx-chat-message-item',
	template: '',
	host: { '[attr.data-message-id]': 'message().id', '[attr.data-highlighted]': 'highlighted()' }
})
class MessageItemStubComponent {
	readonly message = input.required<IChatMessageWithRelations>();
	readonly highlighted = input(false);
}

const ROOT = {
	id: 'root',
	conversationId: 'c1',
	body: 'root',
	replyCount: 6,
	createdAt: '2026-01-02T08:00:00Z'
} as unknown as IChatMessageWithRelations;
const REPLIES = [1, 2, 3, 4, 5, 6].map(
	(at) =>
		({
			id: `r${at}`,
			conversationId: 'c1',
			threadRootId: 'root',
			body: `r${at}`,
			createdAt: `2026-01-02T09:00:0${at}Z`
		}) as unknown as IChatMessageWithRelations
);

const MINE = {
	id: 'mine',
	conversationId: 'c1',
	threadRootId: 'root',
	body: 'mine',
	createdAt: '2026-01-02T10:00:00Z'
} as unknown as IChatMessageWithRelations;

describe('ThreadPaneComponent, opened at a reply', () => {
	let fixture: ComponentFixture<ThreadPaneComponent>;
	let thread: jest.Mock;
	let send: jest.Mock;
	let ticks: Subject<void>;
	let hints: Subject<Partial<ChatHint>>;
	let catchUp: Subject<void>;
	let scrolledTo: (string | null)[];
	const scrollIntoView = Element.prototype.scrollIntoView;

	beforeEach(async () => {
		// The poll rests while the tab is hidden, and the test's browser says it is.
		jest.spyOn(document, 'hidden', 'get').mockReturnValue(false);
		ticks = new Subject<void>();
		hints = new Subject<Partial<ChatHint>>();
		catchUp = new Subject<void>();
		send = jest.fn(() => of({ message: MINE }));
		scrolledTo = [];
		Element.prototype.scrollIntoView = function (this: Element) {
			scrolledTo.push(this.getAttribute('data-message-id'));
		};
		// Two replies a page, as the API answers them: from the first one, or after a given one.
		thread = jest.fn((_root: string, query: IChatMessagesQuery = {}) => {
			const from = query.after ? REPLIES.findIndex((reply) => reply.id === query.after) + 1 : 0;
			return of({
				root: ROOT,
				messages: REPLIES.slice(from, from + 2),
				hasBefore: from > 0,
				hasAfter: from + 2 < REPLIES.length
			});
		});
		await TestBed.configureTestingModule({
			imports: [ThreadPaneComponent, NbThemeModule.forRoot()],
			providers: [
				{
					provide: ChatUiService,
					useValue: { thread, send, markThreadRead: () => of({ updated: 0 }), notifyChanged: jest.fn() }
				},
				{ provide: ChatLiveService, useValue: { hints$: hints, catchUp$: catchUp, ticks: () => ticks } },
				{ provide: ChatFilesStore, useValue: { byDocument: signal(new Map()), ensureFor: jest.fn() } },
				{
					provide: ChatTasksService,
					useValue: { summaries: signal(new Map()), ensure: jest.fn(), refreshAll: jest.fn() }
				},
				{ provide: ChatCreateTaskFlow, useValue: {} },
				{ provide: ChatConfirm, useValue: {} },
				{ provide: ToastrService, useValue: { danger: jest.fn() } }
			]
		})
			.overrideComponent(ThreadPaneComponent, {
				set: {
					imports: [
						FormsModule,
						NbCheckboxModule,
						NbIconModule,
						NbSpinnerModule,
						NbTooltipModule,
						TranslatePipe,
						MessageItemStubComponent
					],
					schemas: [CUSTOM_ELEMENTS_SCHEMA]
				}
			})
			.compileComponents();
		fixture = TestBed.createComponent(ThreadPaneComponent);
		fixture.componentRef.setInput('rootMessageId', 'root');
		fixture.componentRef.setInput('conversationId', 'c1');
		fixture.componentRef.setInput('people', { byEmployee: new Map(), byUser: new Map(), list: [] });
	});

	afterEach(() => {
		Element.prototype.scrollIntoView = scrollIntoView;
		jest.restoreAllMocks();
	});

	const rows = (selector = ''): (string | null)[] =>
		Array.from((fixture.nativeElement as HTMLElement).querySelectorAll(`ngx-chat-message-item${selector}`)).map(
			(row) => row.getAttribute('data-message-id')
		);
	const pageOf = (messages: IChatMessageWithRelations[], hasAfter: boolean) => ({
		root: ROOT,
		messages,
		hasBefore: true,
		hasAfter
	});
	const moreButton = (): HTMLButtonElement | null =>
		(fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-test="load-more-replies"]');
	function reply(): void {
		fixture.debugElement
			.query(By.css('ngx-chat-message-composer'))
			.triggerEventHandler('submitted', { body: 'mine', mentionEmployeeIds: [], attachmentIds: [] });
	}
	/** Another thread, and this one again. */
	async function leaveAndComeBack(highlightId: string | null): Promise<void> {
		thread.mockReturnValueOnce(NEVER);
		fixture.componentRef.setInput('rootMessageId', 'other');
		await show(null);
		fixture.componentRef.setInput('rootMessageId', 'root');
		await show(highlightId);
	}
	async function show(highlightId: string | null): Promise<void> {
		fixture.componentRef.setInput('highlightId', highlightId);
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	}

	it('shows the first page when no reply is linked to', async () => {
		await show(null);
		expect(thread).toHaveBeenCalledTimes(1);
		expect(rows()).toEqual(['root', 'r1', 'r2']);
		expect(scrolledTo).toEqual([]);
	});

	it('scrolls to a reply of the first page and highlights it', async () => {
		await show('r2');
		expect(thread).toHaveBeenCalledTimes(1);
		expect(rows('[data-highlighted="true"]')).toEqual(['r2']);
		expect(scrolledTo).toEqual(['r2']);
	});

	it('reads on to a later reply, with every reply before it shown', async () => {
		await show('r5');
		expect(thread.mock.calls.slice(1)).toEqual([
			['root', { after: 'r2', limit: 200 }],
			['root', { after: 'r4', limit: 200 }]
		]);
		expect(rows()).toEqual(['root', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6']);
		expect(rows('[data-highlighted="true"]')).toEqual(['r5']);
		expect(scrolledTo).toEqual(['r5']);
	});

	it('goes to another reply of the open thread when the link changes', async () => {
		await show('r1');
		await show('r4');
		expect(scrolledTo).toEqual(['r1', 'r4']);
		expect(rows('[data-highlighted="true"]')).toEqual(['r4']);
	});

	it('goes on to the linked reply after a page of replies that is already being read', async () => {
		await show(null);
		const more = new Subject<unknown>();
		thread.mockReturnValueOnce(more);
		(fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('[data-test="load-more-replies"]')?.click();
		await show('r5');
		expect(scrolledTo).toEqual([]);
		more.next({ root: ROOT, messages: REPLIES.slice(2, 4), hasBefore: true, hasAfter: true });
		await show('r5');
		expect(rows('[data-highlighted="true"]')).toEqual(['r5']);
		expect(scrolledTo).toEqual(['r5']);
	});

	it('scrolls to a linked reply that only the poll brings, once', async () => {
		thread.mockReturnValueOnce(of(pageOf(REPLIES.slice(0, 2), false)));
		await show(null);
		await show('r3');
		expect(scrolledTo).toEqual([]);

		thread.mockReturnValueOnce(of(pageOf(REPLIES.slice(2, 3), false)));
		ticks.next();
		await show('r3');
		expect(rows('[data-highlighted="true"]')).toEqual(['r3']);
		expect(scrolledTo).toEqual(['r3']);

		thread.mockReturnValueOnce(of(pageOf(REPLIES.slice(3, 4), false)));
		ticks.next();
		await show('r3');
		expect(rows()).toEqual(['root', 'r1', 'r2', 'r3', 'r4']);
		expect(scrolledTo).toEqual(['r3']);
	});

	it('scrolls to a linked reply that a catch-up brings', async () => {
		thread.mockReturnValueOnce(of(pageOf(REPLIES.slice(0, 2), false)));
		await show('r3');
		thread.mockReturnValue(of(pageOf(REPLIES.slice(0, 3), false)));
		catchUp.next();
		await show('r3');
		expect(scrolledTo).toEqual(['r3']);
	});

	it('reaches the linked reply when I reply on the way to it', async () => {
		const more = new Subject<unknown>();
		await show(null);
		thread.mockReturnValueOnce(more);
		await show('r5');
		reply();
		more.next(pageOf(REPLIES.slice(2, 4), true));
		await show('r5');
		// On from the last reply read, not from mine at the end of the thread.
		expect(thread.mock.calls.slice(1)).toEqual([
			['root', { after: 'r2', limit: 200 }],
			['root', { after: 'r4', limit: 200 }]
		]);
		expect(rows()).toEqual(['root', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'mine']);
		expect(scrolledTo).toEqual(['r5']);
	});

	it('polls for what was written before my own reply too, until a page brings mine', async () => {
		thread.mockReturnValueOnce(of(pageOf(REPLIES.slice(0, 2), false)));
		await show(null);
		reply();
		thread.mockReturnValue(of(pageOf([REPLIES[2], MINE], false)));
		ticks.next();
		expect(thread).toHaveBeenLastCalledWith('root', { after: 'r2' });
		await show(null);
		expect(rows()).toEqual(['root', 'r1', 'r2', 'r3', 'mine']);
		ticks.next();
		expect(thread).toHaveBeenLastCalledWith('root', { after: 'mine' });
	});

	it('drops a page of replies asked for before the thread was left and opened again', async () => {
		const [old, current] = [new Subject<unknown>(), new Subject<unknown>()];
		await show(null);
		thread.mockReturnValueOnce(old);
		await show('r5');
		thread.mockReturnValueOnce(NEVER);
		fixture.componentRef.setInput('rootMessageId', 'other');
		await show(null);
		thread.mockReturnValueOnce(of(pageOf(REPLIES.slice(0, 2), true))).mockReturnValueOnce(current);
		fixture.componentRef.setInput('rootMessageId', 'root');
		await show('r5');

		old.next(pageOf(REPLIES.slice(2, 4), false));
		await show('r5');
		expect(rows()).toEqual(['root', 'r1', 'r2']);
		expect(moreButton()).not.toBeNull();
		current.next(pageOf(REPLIES.slice(2, 6), false));
		await show('r5');
		expect(scrolledTo).toEqual(['r5']);
	});

	it('drops the failure of such a page: the one asked for since is still on its way', async () => {
		const [old, current] = [new Subject<unknown>(), new Subject<unknown>()];
		await show(null);
		thread.mockReturnValueOnce(old);
		moreButton()?.click();
		await leaveAndComeBack(null);
		thread.mockReturnValueOnce(current);
		moreButton()?.click();
		await show(null);
		const asked = thread.mock.calls.length;

		old.error(new Error('gone'));
		await show(null);
		expect(moreButton()?.disabled).toBe(true);
		moreButton()?.click();
		expect(thread).toHaveBeenCalledTimes(asked);
		current.next(pageOf(REPLIES.slice(2, 6), false));
		await show(null);
		expect(rows()).toEqual(['root', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6']);
	});

	it('drops a first page asked for before the thread was left and opened again', async () => {
		const first = new Subject<unknown>();
		thread.mockReturnValueOnce(first);
		await show(null);
		await leaveAndComeBack(null);
		expect(rows()).toEqual(['root', 'r1', 'r2']);
		first.next(pageOf(REPLIES.slice(0, 1), false));
		await show(null);
		expect(rows()).toEqual(['root', 'r1', 'r2']);
	});

	it('drops a catch-up begun before the thread was left and opened again', async () => {
		const stale = new Subject<unknown>();
		await show(null);
		thread.mockReturnValueOnce(stale);
		catchUp.next();
		await leaveAndComeBack('r5');
		expect(moreButton()).toBeNull();
		// Every reply is shown: the first page of then does not say what follows.
		stale.next(pageOf(REPLIES.slice(0, 2), true));
		await show('r5');
		expect(moreButton()).toBeNull();
	});

	it('gives the linked reply up when a page on the way to it fails', async () => {
		await show(null);
		thread.mockReturnValueOnce(throwError(() => new Error('down')));
		await show('r5');
		expect(thread).toHaveBeenCalledTimes(2);
		catchUp.next();
		await show('r5');
		// The catch-up's own read, and no page after it.
		expect(thread).toHaveBeenCalledTimes(3);
		expect(thread).toHaveBeenLastCalledWith('root');
		moreButton()?.click();
		await show('r5');
		expect(rows()).toEqual(['root', 'r1', 'r2', 'r3', 'r4']);
		expect(scrolledTo).toEqual([]);
	});

	it('still reads the later replies when every one read so far was deleted', async () => {
		await show(null);
		reply();
		for (const gone of REPLIES.slice(0, 2)) {
			thread.mockReturnValueOnce(of(pageOf([{ ...gone, deletedAt: new Date() }], true)));
			hints.next({
				name: CHAT_EVENT_NAMES.MESSAGE_DELETED,
				messageId: String(gone.id),
				threadRootId: 'root'
			});
		}
		await show(null);
		expect(rows()).toEqual(['root', 'mine']);
		thread.mockReturnValueOnce(of(pageOf(REPLIES.slice(2, 4), true)));
		moreButton()?.click();
		expect(thread).toHaveBeenLastCalledWith('root', {});
		await show(null);
		expect(rows()).toEqual(['root', 'r3', 'r4', 'mine']);
	});

	it('stops at the end of the thread for a reply that is not in it', async () => {
		await show('gone');
		expect(thread).toHaveBeenCalledTimes(3);
		expect(scrolledTo).toEqual([]);
	});
});
