// The ui-core barrel boots half the app (and needs packages this spec does not): what the pane names from it is doubled.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	RealtimeSocketService: class RealtimeSocketService {}
}));
import { Component, CUSTOM_ELEMENTS_SCHEMA, input, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { NbCheckboxModule, NbIconModule, NbSpinnerModule, NbThemeModule, NbTooltipModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { NEVER, of, Subject } from 'rxjs';
import { IChatMessagesQuery, IChatMessageWithRelations } from '@gauzy/contracts';
import { ToastrService } from '@gauzy/ui-core/core';
import { ChatConfirm } from '../../dialogs/chat-confirm-dialog.component';
import { ChatCreateTaskFlow } from '../../dialogs/chat-task-dialogs.component';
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

describe('ThreadPaneComponent, opened at a reply', () => {
	let fixture: ComponentFixture<ThreadPaneComponent>;
	let thread: jest.Mock;
	let scrolledTo: (string | null)[];
	const scrollIntoView = Element.prototype.scrollIntoView;

	beforeEach(async () => {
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
					useValue: { thread, markThreadRead: () => of({ updated: 0 }), notifyChanged: jest.fn() }
				},
				{ provide: ChatLiveService, useValue: { hints$: NEVER, catchUp$: NEVER, ticks: () => NEVER } },
				{ provide: ChatFilesStore, useValue: { byDocument: signal(new Map()), ensureFor: jest.fn() } },
				{ provide: ChatTasksService, useValue: { summaries: signal(new Map()), ensure: jest.fn() } },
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
	});

	const rows = (selector = ''): (string | null)[] =>
		Array.from((fixture.nativeElement as HTMLElement).querySelectorAll(`ngx-chat-message-item${selector}`)).map(
			(row) => row.getAttribute('data-message-id')
		);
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

	it('stops at the end of the thread for a reply that is not in it', async () => {
		await show('gone');
		expect(thread).toHaveBeenCalledTimes(3);
		expect(scrolledTo).toEqual([]);
	});
});
