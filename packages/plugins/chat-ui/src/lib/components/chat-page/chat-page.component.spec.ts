// The ui-core barrel boots half the app (and needs packages this spec does not): what the page names from it is doubled.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	RealtimeSocketService: class RealtimeSocketService {}
}));
import { DatePipe } from '@angular/common';
import { Component, CUSTOM_ELEMENTS_SCHEMA, input, output } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter, Router, RouterLink, RouterOutlet } from '@angular/router';
import { NbCardModule, NbDialogService, NbIconModule, NbSpinnerModule, NbThemeModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { EMPTY, NEVER, of } from 'rxjs';
import {
	ChatConversationKindEnum,
	ChatNotifyLevelEnum,
	IChatConversationWithState,
	IChatMemberState,
	IChatMessageWithRelations
} from '@gauzy/contracts';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import { CHAT_VIEW_ROUTES } from '../../chat-ui.plugin';
import { ChatAvailabilityService } from '../../services/chat-availability.service';
import { ChatLiveService } from '../../services/chat-live.service';
import { ChatPeopleService, EMPTY_PEOPLE } from '../../services/chat-people.service';
import { ChatUiService } from '../../services/chat-ui.service';
import { ChatMessageAnchor } from '../conversation-view/conversation-view.component';
import { ChatPageComponent } from './chat-page.component';

@Component({ selector: 'ngx-chat-conversation-list', template: '' })
class ListStubComponent {
	readonly conversations = input<readonly IChatConversationWithState[]>([]);
	readonly view = input<string>();
	readonly activeId = input<string | null>(null);
	readonly stateChanged = output<{ conversationId: string; state: IChatMemberState }>();
}

@Component({ selector: 'ngx-chat-conversation-view', template: '' })
class ConversationStubComponent {
	readonly conversation = input.required<IChatConversationWithState>();
	readonly highlightId = input<string | null>(null);
	readonly anchored = output<ChatMessageAnchor>();
	readonly openThread = output<Pick<IChatMessageWithRelations, 'id'>>();
	readonly linkGone = output<void>();
}

@Component({ selector: 'ngx-chat-thread-pane', template: '' })
class ThreadStubComponent {
	readonly rootMessageId = input.required<string>();
	readonly highlightId = input<string | null>(null);
}

@Component({ selector: 'ngx-chat-search-page', template: '' })
class SearchStubComponent {
	readonly conversations = input<readonly IChatConversationWithState[]>([]);
}

@Component({ imports: [RouterOutlet], template: '<router-outlet></router-outlet>' })
class RootComponent {}

const state = (notifyLevel: ChatNotifyLevelEnum) =>
	({ notifyLevel, unreadCount: 0, mentionCount: 0, isFavorite: false }) as IChatMemberState;
const GENERAL = {
	id: 'c1',
	kind: ChatConversationKindEnum.CHANNEL,
	name: 'general',
	members: [],
	state: state(ChatNotifyLevelEnum.ALL)
} as unknown as IChatConversationWithState;

describe('ChatPageComponent, its views and permalinks', () => {
	let fixture: ComponentFixture<RootComponent>;
	let router: Router;

	beforeEach(async () => {
		await TestBed.configureTestingModule({
			imports: [RootComponent, NbThemeModule.forRoot()],
			providers: [
				provideRouter([{ path: 'pages/chat', component: ChatPageComponent, children: CHAT_VIEW_ROUTES }]),
				{
					provide: ChatUiService,
					useValue: {
						changed$: NEVER,
						states: () => of({ conversations: [], threads: [] }),
						threads: () => of([]),
						listMine: () => of({ conversations: [GENERAL], categories: [] }),
						getConversation: () => EMPTY
					}
				},
				{ provide: ChatLiveService, useValue: { hints$: NEVER, catchUp$: NEVER, ticks: () => NEVER } },
				{ provide: ChatAvailabilityService, useValue: { scope$: of('scope') } },
				{ provide: ChatPeopleService, useValue: { people: () => of(EMPTY_PEOPLE) } },
				{
					provide: Store,
					useValue: {
						user$: of(null),
						selectedOrganization$: of(null),
						userRolePermissions$: of([]),
						hasPermission: () => false
					}
				},
				{ provide: ToastrService, useValue: {} },
				{ provide: NbDialogService, useValue: {} }
			]
		})
			.overrideComponent(ChatPageComponent, {
				set: {
					imports: [
						DatePipe,
						RouterLink,
						NbCardModule,
						NbIconModule,
						NbSpinnerModule,
						TranslatePipe,
						ListStubComponent,
						ConversationStubComponent,
						ThreadStubComponent,
						SearchStubComponent
					],
					schemas: [CUSTOM_ELEMENTS_SCHEMA]
				}
			})
			.compileComponents();
		router = TestBed.inject(Router);
		fixture = TestBed.createComponent(RootComponent);
	});

	afterEach(() => fixture.destroy());

	async function settle(): Promise<void> {
		fixture.detectChanges();
		// The list is read on a timer of 0 ms.
		await new Promise((resolve) => setTimeout(resolve));
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	}
	async function open(url: string): Promise<void> {
		await router.navigateByUrl(url);
		await settle();
	}
	const list = (): ListStubComponent => fixture.debugElement.query(By.directive(ListStubComponent)).componentInstance;
	const conversation = (): ConversationStubComponent | null =>
		fixture.debugElement.query(By.directive(ConversationStubComponent))?.componentInstance ?? null;
	const thread = (): ThreadStubComponent | null =>
		fixture.debugElement.query(By.directive(ThreadStubComponent))?.componentInstance ?? null;
	const search = (): SearchStubComponent | null =>
		fixture.debugElement.query(By.directive(SearchStubComponent))?.componentInstance ?? null;

	it('shows the search beside the list, over my conversations', async () => {
		await open('/pages/chat/search?q=invoice');
		expect(search()?.conversations()).toEqual([GENERAL]);
		expect(conversation()).toBeNull();
		expect(list().view()).toBe('search');
		expect(list().activeId()).toBeNull();
	});

	it('highlights the message of a permalink, and of ?message= as before', async () => {
		await open('/pages/chat/c1/m/m1');
		expect(conversation()?.conversation().id).toBe('c1');
		expect(conversation()?.highlightId()).toBe('m1');
		expect(list().view()).toBe('conversation');
		expect(list().activeId()).toBe('c1');

		await open('/pages/chat/c1?message=m2');
		expect(conversation()?.highlightId()).toBe('m2');

		await open('/pages/chat/c1');
		expect(conversation()?.highlightId()).toBeNull();
	});

	it('opens the thread of a reply that is only there, and highlights the reply in it', async () => {
		await open('/pages/chat/c1/m/r1');
		expect(thread()).toBeNull();
		conversation()?.anchored.emit({ messageId: 'r1', threadRootId: 'm1', threadOnly: true });
		await settle();
		expect(router.url).toBe('/pages/chat/c1/m/r1?thread=m1');
		expect(thread()?.rootMessageId()).toBe('m1');
		expect(thread()?.highlightId()).toBe('r1');
	});

	it('leaves the thread closed for a reply shown in the conversation too, and highlights it in an open one', async () => {
		await open('/pages/chat/c1/m/r1');
		conversation()?.anchored.emit({ messageId: 'r1', threadRootId: 'm1', threadOnly: false });
		await settle();
		expect(router.url).toBe('/pages/chat/c1/m/r1');

		await open('/pages/chat/c1/m/r1?thread=m1');
		expect(thread()?.highlightId()).toBe('r1');
		// Another thread does not hold it.
		await open('/pages/chat/c1/m/r1?thread=m9');
		expect(thread()?.highlightId()).toBeNull();
	});

	it('keeps a thread opened beside the linked reply, also when that address is opened again', async () => {
		const found: ChatMessageAnchor = { messageId: 'r1', threadRootId: 'm1', threadOnly: true };
		await open('/pages/chat/c1/m/r1');
		conversation()?.anchored.emit(found);
		await settle();
		conversation()?.openThread.emit({ id: 'm9' });
		await settle();
		expect(router.url).toBe('/pages/chat/c1/m/r1?thread=m9');

		// A reload, or Back from another page: the thread of the address is the one the person had open.
		await open('/pages/chat/threads');
		await open('/pages/chat/c1/m/r1?thread=m9');
		conversation()?.anchored.emit(found);
		await settle();
		expect(router.url).toBe('/pages/chat/c1/m/r1?thread=m9');
		expect(thread()?.rootMessageId()).toBe('m9');
	});

	it('leaves the link of a message that is gone, and the thread a search hit opened for it', async () => {
		await open('/pages/chat/c1/m/r1?thread=m1');
		expect(thread()).not.toBeNull();
		conversation()?.linkGone.emit();
		await settle();
		expect(router.url).toBe('/pages/chat/c1');
		expect(thread()).toBeNull();
		expect(conversation()?.highlightId()).toBeNull();
	});

	it("puts a level chosen in the list into the conversation's state", async () => {
		await open('/pages/chat/c1');
		list().stateChanged.emit({ conversationId: 'c1', state: state(ChatNotifyLevelEnum.MUTED) });
		fixture.detectChanges();
		expect(list().conversations()[0].state?.notifyLevel).toBe(ChatNotifyLevelEnum.MUTED);
		expect(conversation()?.conversation().state?.notifyLevel).toBe(ChatNotifyLevelEnum.MUTED);
	});
});
