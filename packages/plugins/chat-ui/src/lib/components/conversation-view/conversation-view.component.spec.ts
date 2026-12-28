// The ui-core barrel boots half the app (and needs packages this spec does not): what the chat names from it is doubled.
jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {}, ToastrService: class ToastrService {}, RealtimeSocketService: class RealtimeSocketService {} }));
import { HttpErrorResponse } from '@angular/common/http';
import { Component, CUSTOM_ELEMENTS_SCHEMA, input, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, RouterLink } from '@angular/router';
import { NbDialogService, NbIconModule, NbSpinnerModule, NbThemeModule, NbTooltipModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { NEVER, of, Subject, throwError } from 'rxjs';
import { ChatConversationKindEnum, IChatConversationWithState, IChatMemberState, IChatMessagePage, IChatMessageWithRelations } from '@gauzy/contracts';
import { ToastrService } from '@gauzy/ui-core/core';
import { ChatConfirm } from '../../dialogs/chat-confirm-dialog.component';
import { ChatCreateTaskFlow } from '../../dialogs/chat-task-dialogs.component';
import { ChatFilesStore } from '../../services/chat-files.store';
import { ChatLiveService } from '../../services/chat-live.service';
import { ChatTasksService } from '../../services/chat-tasks.service';
import { ChatUiService } from '../../services/chat-ui.service';
import { ChatMessageAnchor, ConversationViewComponent, unreadMarkerId } from './conversation-view.component';

const message = (id: string, deleted = false) => ({ id, deletedAt: deleted ? new Date() : null }) as unknown as IChatMessageWithRelations;
const state = (unreadCount: number, lastReadMessageId: string | null = null) => ({ unreadCount, lastReadMessageId }) as unknown as IChatMemberState;

describe('unreadMarkerId', () => {
	it('puts the line after my read position when it is loaded', () => {
		expect(unreadMarkerId([message('a'), message('b'), message('c')], state(2, 'a'))).toBe('b');
		expect(unreadMarkerId([message('a'), message('b')], state(1, 'b'))).toBeNull();
	});

	it('counts back the unread messages when my read position is not loaded', () => {
		expect(unreadMarkerId([message('a'), message('b'), message('c')], state(2))).toBe('b');
		// More unread than loaded: above the first loaded message.
		expect(unreadMarkerId([message('a'), message('b')], state(5))).toBe('a');
	});

	it('skips the deleted messages the server does not count as unread', () => {
		// A deleted thread root stays in the list; the one unread message is `a`, not the root after it.
		expect(unreadMarkerId([message('read'), message('a'), message('root', true)], state(1))).toBe('a');
		expect(unreadMarkerId([message('gone', true), message('a')], state(3))).toBe('a');
	});

	it('draws no line when nothing is unread', () => {
		expect(unreadMarkerId([message('a')], state(0))).toBeNull();
		expect(unreadMarkerId([message('a')], null)).toBeNull();
		expect(unreadMarkerId([], state(2))).toBeNull();
	});
});

// Browsers have it, the test's one does not; the ids here need no escaping.
Object.defineProperty(globalThis, 'CSS', { value: { escape: (text: string) => text }, configurable: true });

/** A message row as the view hands it over: which message, and whether it is the highlighted one. */
@Component({
	selector: 'ngx-chat-message-item',
	template: '',
	host: { '[attr.data-message-id]': 'message().id', '[attr.data-highlighted]': 'highlighted()' }
})
class MessageItemStubComponent {
	readonly message = input.required<IChatMessageWithRelations>();
	readonly highlighted = input(false);
}

describe('ConversationViewComponent, opened at a message', () => {
	let fixture: ComponentFixture<ConversationViewComponent>;
	let messages: jest.Mock;
	let read: jest.Mock;
	let catchUp: Subject<void>;
	let toastr: { warning: jest.Mock; danger: jest.Mock };
	let anchors: ChatMessageAnchor[];
	let gone: jest.Mock;
	let scrolledTo: (string | null)[];
	const scrollIntoView = Element.prototype.scrollIntoView;
	const scrollTo = Element.prototype.scrollTo;

	const at = (id: string, over: Partial<IChatMessageWithRelations> = {}) =>
		({ id, conversationId: 'c1', body: id, createdAt: `2026-01-02T09:00:0${id.slice(1)}Z`, ...over }) as unknown as IChatMessageWithRelations;
	const pageOf = (...list: IChatMessageWithRelations[]) => ({ messages: list, hasBefore: false, hasAfter: true }) as IChatMessagePage;
	const conversation = (id: string, mine: IChatMemberState | null = null) =>
		({ id, kind: ChatConversationKindEnum.CHANNEL, name: id, members: [], memberCount: 2, state: mine }) as unknown as IChatConversationWithState;

	beforeEach(async () => {
		scrolledTo = [];
		// Not drawn by the test's browser: the rows only tell which of them was scrolled to.
		Element.prototype.scrollIntoView = function (this: Element) {
			scrolledTo.push(this.getAttribute('data-message-id'));
		};
		Element.prototype.scrollTo = (() => undefined) as typeof Element.prototype.scrollTo;
		messages = jest.fn(() => of(pageOf(at('m1'), at('m2'), at('m3'))));
		read = jest.fn(() => of({ events: [] }));
		catchUp = new Subject<void>();
		toastr = { warning: jest.fn(), danger: jest.fn() };
		await TestBed.configureTestingModule({
			imports: [ConversationViewComponent, NbThemeModule.forRoot()],
			providers: [
				provideRouter([]),
				{ provide: ChatUiService, useValue: { messages, read, notifyChanged: jest.fn(), members: () => of([]) } },
				{ provide: ChatLiveService, useValue: { hints$: NEVER, catchUp$: catchUp, ticks: () => NEVER } },
				{ provide: ChatFilesStore, useValue: { byDocument: signal(new Map()), ensureFor: jest.fn() } },
				{ provide: ChatTasksService, useValue: { summaries: signal(new Map()), ensure: jest.fn(), refreshAll: jest.fn() } },
				{ provide: NbDialogService, useValue: {} },
				{ provide: ChatCreateTaskFlow, useValue: {} },
				{ provide: ChatConfirm, useValue: {} },
				{ provide: ToastrService, useValue: toastr }
			]
		})
			.overrideComponent(ConversationViewComponent, {
				set: { imports: [RouterLink, NbIconModule, NbSpinnerModule, NbTooltipModule, TranslatePipe, MessageItemStubComponent], schemas: [CUSTOM_ELEMENTS_SCHEMA] }
			})
			.compileComponents();
		fixture = TestBed.createComponent(ConversationViewComponent);
		anchors = [];
		fixture.componentInstance.anchored.subscribe((anchor) => anchors.push(anchor));
		gone = jest.fn();
		fixture.componentInstance.linkGone.subscribe(gone);
		fixture.componentRef.setInput('conversation', conversation('c1'));
		fixture.componentRef.setInput('people', { byEmployee: new Map(), byUser: new Map(), list: [] });
	});

	afterEach(() => {
		Element.prototype.scrollIntoView = scrollIntoView;
		Element.prototype.scrollTo = scrollTo;
	});

	const highlighted = (): (string | null)[] =>
		Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('[data-highlighted="true"]')).map((row) => row.getAttribute('data-message-id'));
	async function show(highlightId: string | null): Promise<void> {
		fixture.componentRef.setInput('highlightId', highlightId);
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	}

	it('reads the page around the linked message, highlights it and scrolls to it', async () => {
		await show('m2');
		expect(messages).toHaveBeenCalledTimes(1);
		expect(messages).toHaveBeenCalledWith('c1', { around: 'm2' });
		expect(highlighted()).toEqual(['m2']);
		expect(scrolledTo).toEqual(['m2']);
		expect(anchors).toEqual([{ messageId: 'm2', threadRootId: null, threadOnly: false }]);
	});

	it('marks nothing when the link goes while its page is still being read', async () => {
		const page = new Subject<IChatMessagePage>();
		messages.mockReturnValue(page);
		await show('m2');
		await show(null);
		page.next(pageOf(at('m1'), at('m2'), at('m3')));
		page.complete();
		await show(null);
		expect((fixture.nativeElement as HTMLElement).querySelectorAll('[data-message-id]')).toHaveLength(3);
		expect(highlighted()).toEqual([]);
		expect(anchors).toEqual([]);
	});

	it('says nothing of a message that is gone once its link went too, and opens the newest page', async () => {
		const page = new Subject<IChatMessagePage>();
		messages.mockReturnValueOnce(page);
		await show('m7');
		await show(null);
		page.error(new HttpErrorResponse({ status: 404 }));
		await show(null);
		expect(toastr.warning).not.toHaveBeenCalled();
		// The page would leave the address, and a thread opened since.
		expect(gone).not.toHaveBeenCalled();
		expect(messages).toHaveBeenLastCalledWith('c1', {});
		expect((fixture.nativeElement as HTMLElement).querySelectorAll('[data-message-id]')).toHaveLength(3);
	});

	it("says nothing when the link went while its thread's root was being read", async () => {
		const root = new Subject<IChatMessagePage>();
		messages.mockReturnValueOnce(of(pageOf(at('m9', { threadRootId: 'm2', alsoInConversation: false })))).mockReturnValueOnce(root);
		await show('m9');
		await show(null);
		root.error(new HttpErrorResponse({ status: 404 }));
		await show(null);
		expect(toastr.warning).not.toHaveBeenCalled();
		expect(gone).not.toHaveBeenCalled();
		expect(messages).toHaveBeenLastCalledWith('c1', {});
	});

	it('drops a catch-up of the newest messages when a link opens at an older one', async () => {
		const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(false);
		fixture.componentRef.setInput('conversation', conversation('c1', state(1, 'm1')));
		messages.mockReturnValueOnce(of({ ...pageOf(at('m2'), at('m3')), hasAfter: false }));
		await show(null);
		expect(read.mock.calls).toEqual([['c1', 'm3']]);

		const newest = new Subject<IChatMessagePage>();
		const linked = new Subject<IChatMessagePage>();
		messages.mockReturnValueOnce(newest).mockReturnValueOnce(linked);
		catchUp.next();
		await show('m1');
		newest.next({ ...pageOf(at('m3'), at('m8')), hasAfter: false });
		await show('m1');
		// Nobody saw m8: the view is on its way to m1.
		expect(read).toHaveBeenCalledTimes(1);
		linked.next(pageOf(at('m1'), at('m2')));
		await show('m1');
		expect(highlighted()).toEqual(['m1']);
		expect(read).toHaveBeenCalledTimes(1);
		hidden.mockRestore();
	});

	it('goes to another message of the open conversation when the link changes, and only drops the mark when it goes', async () => {
		await show('m2');
		await show('m3');
		expect(messages).toHaveBeenLastCalledWith('c1', { around: 'm3' });
		expect(highlighted()).toEqual(['m3']);
		expect(scrolledTo).toEqual(['m2', 'm3']);

		await show(null);
		expect(messages).toHaveBeenCalledTimes(2);
		expect(highlighted()).toEqual([]);
	});

	it('shows the message linked last when an earlier one answers late', async () => {
		const late = new Subject<IChatMessagePage>();
		messages.mockReturnValueOnce(late);
		await show('m1');
		await show('m3');
		late.next(pageOf(at('m1')));
		fixture.detectChanges();
		expect(highlighted()).toEqual(['m3']);
		expect(anchors).toEqual([{ messageId: 'm3', threadRootId: null, threadOnly: false }]);
	});

	it("opens at the thread's root for a reply that is only in the thread, and tells the page the thread", async () => {
		messages.mockReturnValueOnce(of(pageOf(at('m1'), at('m9', { threadRootId: 'm2', alsoInConversation: false }))));
		await show('m9');
		expect(messages.mock.calls).toEqual([
			['c1', { around: 'm9' }],
			['c1', { around: 'm2' }]
		]);
		expect(anchors).toEqual([{ messageId: 'm9', threadRootId: 'm2', threadOnly: true }]);
		// The reply is not among the conversation's messages.
		expect((fixture.nativeElement as HTMLElement).querySelector('[data-message-id="m9"]')).toBeNull();
		expect(highlighted()).toEqual(['m2']);
	});

	it('highlights a reply that was sent to the conversation too, in its place', async () => {
		messages.mockReturnValue(of(pageOf(at('m1'), at('m3', { threadRootId: 'm1', alsoInConversation: true }))));
		await show('m3');
		expect(messages).toHaveBeenCalledTimes(1);
		expect(highlighted()).toEqual(['m3']);
		expect(anchors).toEqual([{ messageId: 'm3', threadRootId: 'm1', threadOnly: false }]);
	});

	it('says that a linked message is gone and opens the newest page', async () => {
		messages.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 404 })));
		await show('m7');
		expect(toastr.warning).toHaveBeenCalledWith('CHAT.VIEW.MESSAGE_NOT_FOUND');
		expect(messages).toHaveBeenLastCalledWith('c1', {});
		expect((fixture.nativeElement as HTMLElement).querySelectorAll('ngx-chat-message-item')).toHaveLength(3);
		expect(highlighted()).toEqual([]);
		expect(anchors).toEqual([]);
		expect(gone).toHaveBeenCalledTimes(1);
		// The page then leaves the link: the newest page stays, it is not read again.
		await show(null);
		expect(messages).toHaveBeenCalledTimes(2);
	});

	it('says that a deleted reply is gone instead of opening its thread, which leaves it out', async () => {
		messages.mockReturnValueOnce(of(pageOf(at('m1'), at('m9', { threadRootId: 'm2', alsoInConversation: false, deletedAt: new Date() }))));
		await show('m9');
		expect(toastr.warning).toHaveBeenCalledWith('CHAT.VIEW.MESSAGE_NOT_FOUND');
		expect(messages).toHaveBeenLastCalledWith('c1', {});
		expect(highlighted()).toEqual([]);
		expect(anchors).toEqual([]);
		expect(gone).toHaveBeenCalledTimes(1);
	});

	it('drops the older messages asked for before the list was read around another link', async () => {
		const older = new Subject<IChatMessagePage>();
		messages.mockReturnValueOnce(of({ ...pageOf(at('m3')), hasBefore: true })).mockReturnValueOnce(older);
		await show(null);
		(fixture.nativeElement as HTMLElement).querySelector('[data-test="messages"]')?.dispatchEvent(new Event('scroll'));
		expect(messages).toHaveBeenLastCalledWith('c1', { before: 'm3' });

		messages.mockReturnValueOnce(of({ ...pageOf(at('m8')), hasBefore: true }));
		await show('m8');
		older.next({ ...pageOf(at('m1'), at('m2')), hasBefore: false });
		fixture.detectChanges();
		// Between m2 and m8 there may be messages nobody read: they do not stand side by side.
		const rows = (fixture.nativeElement as HTMLElement).querySelectorAll('[data-message-id]');
		expect(Array.from(rows).map((row) => row.getAttribute('data-message-id'))).toEqual(['m8']);
		// The ones before m8 can still be asked for.
		(fixture.nativeElement as HTMLElement).querySelector('[data-test="messages"]')?.dispatchEvent(new Event('scroll'));
		expect(messages).toHaveBeenLastCalledWith('c1', { before: 'm8' });
	});

	it('offers to try again when the page fails for another reason', async () => {
		messages.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 500 })));
		await show('m2');
		expect(toastr.warning).not.toHaveBeenCalled();
		expect(gone).not.toHaveBeenCalled();
		(fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.link-button')?.click();
		await fixture.whenStable();
		fixture.detectChanges();
		expect(messages).toHaveBeenLastCalledWith('c1', { around: 'm2' });
		expect(highlighted()).toEqual(['m2']);
	});
});
