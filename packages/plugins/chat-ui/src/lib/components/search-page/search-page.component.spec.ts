import { HttpErrorResponse } from '@angular/common/http';
import { Component, signal } from '@angular/core';
import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter, Router, RouterOutlet } from '@angular/router';
import { NbSelectComponent, NbThemeModule } from '@nebular/theme';
import { NEVER, Observable, of, Subject, throwError } from 'rxjs';
import {
	ChatConversationKindEnum,
	ChatVisibilityEnum,
	IChatConversationWithState,
	IChatMessageWithRelations,
	IChatSearchQuery,
	IChatSearchResult
} from '@gauzy/contracts';
import { CHAT_SEARCH_MAX_QUERY, CHAT_SEARCH_PAGE_SIZE, CHAT_SEARCH_TYPING_MS } from '../../chat-ui.constants';
import { ChatPeople } from '../../services/chat-people.service';
import { ChatPresenceService } from '../../services/chat-presence.service';
import { ChatUiService } from '../../services/chat-ui.service';
import { SearchPageComponent } from './search-page.component';

const person = (employeeId: string, name: string) => ({ employeeId, userId: `u-${employeeId}`, name, imageUrl: null });
const ANNA = person('e1', 'Anna Berg');
const BEN = person('e2', 'Ben Ito');
const PEOPLE: ChatPeople = {
	byEmployee: new Map([
		['e1', ANNA],
		['e2', BEN]
	]),
	byUser: new Map(),
	list: [ANNA, BEN]
} as unknown as ChatPeople;

const conversation = (id: string, over: Partial<IChatConversationWithState>) =>
	({ id, members: [], ...over }) as unknown as IChatConversationWithState;
const GENERAL = conversation('general', {
	kind: ChatConversationKindEnum.CHANNEL,
	visibility: ChatVisibilityEnum.PUBLIC,
	name: 'general'
});
const BOARD = conversation('board', {
	kind: ChatConversationKindEnum.CHANNEL,
	visibility: ChatVisibilityEnum.PRIVATE,
	name: 'board'
});
const DIRECT = conversation('direct', {
	kind: ChatConversationKindEnum.DIRECT,
	lastMessageAt: new Date('2026-01-02T09:00:00Z'),
	members: [{ employeeId: 'e1' }, { employeeId: 'e2' }] as IChatConversationWithState['members']
});
const UNUSED_DIRECT = conversation('unused', {
	kind: ChatConversationKindEnum.DIRECT,
	members: [{ employeeId: 'e1' }] as IChatConversationWithState['members']
});

const message = (id: string, over: Partial<IChatMessageWithRelations> = {}) =>
	({
		id,
		conversationId: 'general',
		authorEmployeeId: 'e2',
		body: `Invoice ${id}`,
		createdAt: '2026-01-02T09:00:00Z',
		...over
	}) as unknown as IChatMessageWithRelations;
const page = (messages: IChatMessageWithRelations[], hasMore = false, total = messages.length): IChatSearchResult => ({
	messages,
	total,
	hasMore
});

const conversations = signal<IChatConversationWithState[]>([]);

@Component({
	imports: [SearchPageComponent],
	template: `<ngx-chat-search-page
		[conversations]="conversations()"
		[people]="people"
		meEmployeeId="e1"
	></ngx-chat-search-page>`
})
class SearchHostComponent {
	readonly conversations = conversations;
	readonly people = PEOPLE;
}

@Component({ template: '' })
class ElsewhereComponent {}

@Component({ imports: [RouterOutlet], template: '<router-outlet></router-outlet>' })
class RootComponent {}

describe('SearchPageComponent', () => {
	let fixture: ComponentFixture<RootComponent>;
	let router: Router;
	let search: jest.Mock<Observable<IChatSearchResult>, [IChatSearchQuery]>;

	beforeEach(() => {
		conversations.set([GENERAL, BOARD, DIRECT, UNUSED_DIRECT]);
		search = jest.fn(() => of(page([])));
		TestBed.configureTestingModule({
			imports: [RootComponent, NbThemeModule.forRoot()],
			providers: [
				provideRouter([
					{ path: 'pages/chat/search', component: SearchHostComponent },
					{ path: '**', component: ElsewhereComponent }
				]),
				{ provide: ChatUiService, useValue: { search } },
				{ provide: ChatPresenceService, useValue: { presenceOf: () => 'offline', watch: () => NEVER } }
			]
		});
		router = TestBed.inject(Router);
		fixture = TestBed.createComponent(RootComponent);
	});

	const element = (): HTMLElement => fixture.nativeElement;
	const find = <T extends HTMLElement = HTMLElement>(test: string): T | null =>
		element().querySelector<T>(`[data-test="${test}"]`);
	const textOf = (test: string): string => find(test)?.textContent?.trim() ?? '';
	const box = (): HTMLInputElement => find<HTMLInputElement>('search-input') as HTMLInputElement;
	const hits = (): HTMLAnchorElement[] => Array.from(element().querySelectorAll<HTMLAnchorElement>('a.hit'));

	/** Lets a navigation and the change detection after it run. */
	function settle(ms = 0): void {
		tick(ms);
		fixture.detectChanges();
		tick();
		fixture.detectChanges();
	}

	function open(url: string): void {
		void router.navigateByUrl(url);
		settle();
	}

	function type(text: string): void {
		box().value = text;
		box().dispatchEvent(new Event('input'));
		fixture.detectChanges();
	}

	it('prompts for words, with the focus in the box, and asks nothing before there are any', fakeAsync(() => {
		open('/pages/chat/search');
		expect(find('search-idle')).not.toBeNull();
		expect(document.activeElement).toBe(box());
		expect(search).not.toHaveBeenCalled();
	}));

	it('asks nothing for signs the search leaves out: they would match every message', fakeAsync(() => {
		search.mockReturnValue(of(page([message('m1')])));
		open('/pages/chat/search?q=%22');
		expect(search).not.toHaveBeenCalled();
		expect(find('search-empty')).not.toBeNull();

		// The hits of the words before go too.
		open('/pages/chat/search?q=invoice');
		expect(hits()).toHaveLength(1);
		type('@');
		settle(CHAT_SEARCH_TYPING_MS);
		expect(router.url).toBe('/pages/chat/search?q=@');
		expect(search).toHaveBeenCalledTimes(1);
		expect(hits()).toHaveLength(0);
	}));

	it('searches for the query of the URL, in the one conversation the URL names', fakeAsync(() => {
		open('/pages/chat/search?q=invoice&in=board');
		expect(box().value).toBe('invoice');
		expect(search).toHaveBeenCalledTimes(1);
		expect(search).toHaveBeenCalledWith({
			q: 'invoice',
			conversationId: 'board',
			limit: CHAT_SEARCH_PAGE_SIZE,
			skip: 0
		});
		expect(fixture.debugElement.query(By.directive(NbSelectComponent)).componentInstance.selected).toBe('board');

		open('/pages/chat/search?q=tax');
		expect(box().value).toBe('tax');
		expect(search).toHaveBeenLastCalledWith({ q: 'tax', limit: CHAT_SEARCH_PAGE_SIZE, skip: 0 });
	}));

	it('cuts a query of the URL that is too long, never through a character', fakeAsync(() => {
		const emoji = String.fromCodePoint(0x1f600);
		const asked = (letters: number): string => {
			open(`/pages/chat/search?q=${encodeURIComponent('a'.repeat(letters) + emoji + 'b')}`);
			return search.mock.calls[search.mock.calls.length - 1][0].q;
		};
		expect(asked(CHAT_SEARCH_MAX_QUERY - 2)).toBe('a'.repeat(CHAT_SEARCH_MAX_QUERY - 2) + emoji);
		// Half of the emoji would still fit.
		expect(asked(CHAT_SEARCH_MAX_QUERY - 1)).toBe('a'.repeat(CHAT_SEARCH_MAX_QUERY - 1));
		expect(asked(CHAT_SEARCH_MAX_QUERY)).toBe('a'.repeat(CHAT_SEARCH_MAX_QUERY));
	}));

	it('writes what is typed to the URL after a pause, and at once on Enter', fakeAsync(() => {
		open('/pages/chat/search');
		type('inv');
		tick(CHAT_SEARCH_TYPING_MS - 1);
		type('invoice');
		tick(CHAT_SEARCH_TYPING_MS - 1);
		expect(search).not.toHaveBeenCalled();
		settle(1);
		expect(router.url).toBe('/pages/chat/search?q=invoice');
		expect(search).toHaveBeenCalledTimes(1);

		type('invoice 12');
		element()
			.querySelector('form')
			?.dispatchEvent(new Event('submit', { cancelable: true }));
		settle();
		expect(router.url).toBe('/pages/chat/search?q=invoice%2012');
		expect(search).toHaveBeenCalledTimes(2);
	}));

	it('keeps what was typed while a search for the words before it starts', fakeAsync(() => {
		open('/pages/chat/search');
		type('invoice ');
		// The URL takes the query without the space at its end; the box keeps it for the next word.
		settle(CHAT_SEARCH_TYPING_MS);
		expect(router.url).toBe('/pages/chat/search?q=invoice');
		expect(box().value).toBe('invoice ');
	}));

	it('looks in the conversation picked, and offers those that hold messages', fakeAsync(() => {
		open('/pages/chat/search?q=invoice');
		const select = fixture.debugElement.query(By.directive(NbSelectComponent))
			.componentInstance as NbSelectComponent;
		expect(select.options.map((option) => option.value)).toEqual(['', 'general', 'board', 'direct']);

		select.selectedChange.emit('general');
		settle();
		expect(router.url).toBe('/pages/chat/search?q=invoice&in=general');
		expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ conversationId: 'general', skip: 0 }));
	}));

	it("shows each hit's author, conversation and text, and links to its place", fakeAsync(() => {
		search.mockReturnValue(
			of(
				page([
					message('m1'),
					message('m2', { conversationId: 'direct', authorEmployeeId: 'e1' }),
					message('m3', { conversationId: 'board', threadRootId: 'm0' })
				])
			)
		);
		open('/pages/chat/search?q=invoice');
		const [first, second, third] = hits();
		expect(textOf('search-count')).toBe('CHAT.SEARCH.COUNT');

		expect(first.querySelector('.author')?.textContent).toBe('Ben Ito');
		expect(first.querySelector('[data-test="hit-place"]')?.textContent?.trim()).toBe('general');
		expect(first.querySelector('ngx-chat-person-avatar')).not.toBeNull();
		expect(first.getAttribute('href')).toBe('/pages/chat/general/m/m1');
		expect(first.querySelector('[data-test="hit-thread"]')).toBeNull();

		expect(second.querySelector('[data-test="hit-place"]')?.textContent?.trim()).toBe('CHAT.DIALOG.DIRECT_WITH');

		// A reply: the link opens its thread beside the conversation.
		expect(third.querySelector('[data-test="hit-thread"]')).not.toBeNull();
		expect(third.getAttribute('href')).toBe('/pages/chat/board/m/m3?thread=m0');
	}));

	it('marks the words in the text, and shows markup in a message as text', fakeAsync(() => {
		search.mockReturnValue(of(page([message('m1', { body: '<img src=x onerror=alert(1)> the invoice' })])));
		open('/pages/chat/search?q=invoice');
		const snippet = find('hit-snippet') as HTMLElement;
		expect(snippet.querySelector('img')).toBeNull();
		expect(snippet.textContent?.trim()).toBe('<img src=x onerror=alert(1)> the invoice');
		expect(Array.from(snippet.querySelectorAll('mark')).map((mark) => mark.textContent)).toEqual(['invoice']);
	}));

	it('adds the next page under the first, each message once', fakeAsync(() => {
		search
			.mockReturnValueOnce(of(page([message('m1'), message('m2')], true, 30)))
			.mockReturnValueOnce(of(page([message('m2'), message('m3')], false, 30)));
		open('/pages/chat/search?q=invoice');
		find('search-more')?.click();
		settle();
		// By the place among the matches, however many of them were answered (a deleted one is left out).
		expect(search).toHaveBeenLastCalledWith({
			q: 'invoice',
			limit: CHAT_SEARCH_PAGE_SIZE,
			skip: CHAT_SEARCH_PAGE_SIZE
		});
		expect(hits().map((hit) => hit.getAttribute('data-test'))).toEqual(['hit-m1', 'hit-m2', 'hit-m3']);
		expect(find('search-more')).toBeNull();
	}));

	it('still offers the next page when every match of the first was deleted', fakeAsync(() => {
		search.mockReturnValueOnce(of(page([], true, 21))).mockReturnValueOnce(of(page([message('m1')], false, 21)));
		open('/pages/chat/search?q=invoice');
		expect(find('search-empty')).toBeNull();
		find('search-more')?.click();
		settle();
		expect(hits()).toHaveLength(1);
	}));

	it('keeps the hits and offers to try again when the next page fails', fakeAsync(() => {
		search
			.mockReturnValueOnce(of(page([message('m1')], true, 30)))
			.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 500 })))
			.mockReturnValueOnce(of(page([message('m2')])));
		open('/pages/chat/search?q=invoice');
		find('search-more')?.click();
		settle();
		expect(find('search-more-error')).not.toBeNull();
		expect(hits()).toHaveLength(1);
		find('search-more')?.click();
		settle();
		expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ skip: CHAT_SEARCH_PAGE_SIZE }));
		expect(hits()).toHaveLength(2);
	}));

	it('drops a late answer to an earlier query, and a page of its hits', fakeAsync(() => {
		const slow = new Subject<IChatSearchResult>();
		const slowMore = new Subject<IChatSearchResult>();
		search
			.mockReturnValueOnce(slow)
			.mockReturnValueOnce(of(page([message('m2')], true, 30)))
			.mockReturnValueOnce(slowMore)
			.mockReturnValueOnce(of(page([message('m4')])));
		open('/pages/chat/search?q=first');
		expect(find('search-loading')).not.toBeNull();
		open('/pages/chat/search?q=second');
		slow.next(page([message('m1')]));
		settle();
		expect(hits().map((hit) => hit.getAttribute('data-test'))).toEqual(['hit-m2']);

		find('search-more')?.click();
		open('/pages/chat/search?q=third');
		slowMore.next(page([message('m3')]));
		settle();
		expect(hits().map((hit) => hit.getAttribute('data-test'))).toEqual(['hit-m4']);
	}));

	it('says when nothing matches, and offers every conversation when one was searched', fakeAsync(() => {
		open('/pages/chat/search?q=invoice');
		expect(find('search-empty')).not.toBeNull();
		expect(find('search-everywhere')).toBeNull();

		open('/pages/chat/search?q=invoice&in=general');
		find('search-everywhere')?.click();
		settle();
		expect(router.url).toBe('/pages/chat/search?q=invoice');
	}));

	it('says when the search fails, and searches again on request', fakeAsync(() => {
		search
			.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 503 })))
			.mockReturnValueOnce(of(page([message('m1')])));
		open('/pages/chat/search?q=invoice');
		expect(find('search-error')).not.toBeNull();
		find('search-retry')?.click();
		settle();
		expect(find('search-error')).toBeNull();
		expect(hits()).toHaveLength(1);
	}));

	it('says when the conversation of the URL is not one of mine', fakeAsync(() => {
		search.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 404 })));
		open('/pages/chat/search?q=invoice&in=somewhere');
		expect(find('search-not-found')).not.toBeNull();
		expect(find('search-error')).toBeNull();
	}));

	it('goes back to the prompt when the box is cleared', fakeAsync(() => {
		search.mockReturnValue(of(page([message('m1')])));
		open('/pages/chat/search?q=invoice');
		find('search-clear')?.click();
		settle();
		expect(router.url).toBe('/pages/chat/search');
		expect(box().value).toBe('');
		expect(hits()).toHaveLength(0);
		expect(find('search-idle')).not.toBeNull();
	}));
});
