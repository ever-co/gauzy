// The ui-core barrel boots half the app (and needs packages this spec does not): what the list names from it is doubled.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	RealtimeSocketService: class RealtimeSocketService {}
}));
import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { NbThemeModule } from '@nebular/theme';
import { NEVER, of, throwError } from 'rxjs';
import {
	ChatConversationKindEnum,
	ChatNotifyLevelEnum,
	ChatVisibilityEnum,
	IChatConversationWithState,
	IChatMemberState
} from '@gauzy/contracts';
import { ToastrService } from '@gauzy/ui-core/core';
import { ChatPeople } from '../../services/chat-people.service';
import { ChatPreferencesService } from '../../services/chat-preferences.service';
import { ChatPresenceService } from '../../services/chat-presence.service';
import { ChatSoundService } from '../../services/chat-sound.service';
import { ChatUiService } from '../../services/chat-ui.service';
import { ConversationListComponent } from './conversation-list.component';

const ANNA = { employeeId: 'e1', userId: 'u1', name: 'Anna Berg', imageUrl: null };
const BEN = { employeeId: 'e2', userId: 'u2', name: 'Ben Ito', imageUrl: null };
const PEOPLE = {
	byEmployee: new Map([
		['e1', ANNA],
		['e2', BEN]
	]),
	byUser: new Map(),
	list: [ANNA, BEN]
} as unknown as ChatPeople;

const stateOf = (over: Partial<IChatMemberState> = {}) =>
	({
		notifyLevel: ChatNotifyLevelEnum.ALL,
		unreadCount: 0,
		mentionCount: 0,
		isFavorite: false,
		...over
	}) as IChatMemberState;
const channel = (id: string, state: IChatMemberState | null) =>
	({
		id,
		kind: ChatConversationKindEnum.CHANNEL,
		visibility: ChatVisibilityEnum.PUBLIC,
		name: id,
		members: [],
		state
	}) as unknown as IChatConversationWithState;
const direct = (id: string, state: IChatMemberState) =>
	({
		id,
		kind: ChatConversationKindEnum.DIRECT,
		lastMessageAt: new Date('2026-01-02T09:00:00Z'),
		members: [{ employeeId: 'e1' }, { employeeId: 'e2' }],
		state
	}) as unknown as IChatConversationWithState;

describe('ConversationListComponent', () => {
	let fixture: ComponentFixture<ConversationListComponent>;
	let setState: jest.Mock;
	let toastr: { danger: jest.Mock };
	let changed: { conversationId: string; state: IChatMemberState }[];

	beforeEach(async () => {
		setState = jest.fn((_id: string, input: Partial<IChatMemberState>) =>
			of({ state: stateOf(input), events: [] })
		);
		toastr = { danger: jest.fn() };
		await TestBed.configureTestingModule({
			imports: [ConversationListComponent, NbThemeModule.forRoot()],
			providers: [
				provideRouter([]),
				{ provide: ChatUiService, useValue: { setState } },
				{ provide: ToastrService, useValue: toastr },
				{
					provide: ChatPreferencesService,
					useValue: {
						sound: () => true,
						flash: () => true,
						counts: () => true,
						tone: () => 'chime',
						set: jest.fn(),
						setTone: jest.fn()
					}
				},
				{ provide: ChatSoundService, useValue: { preview: jest.fn() } },
				{ provide: ChatPresenceService, useValue: { presenceOf: () => 'online', watch: () => NEVER } }
			]
		}).compileComponents();
		fixture = TestBed.createComponent(ConversationListComponent);
		fixture.componentRef.setInput('people', PEOPLE);
		fixture.componentRef.setInput('meEmployeeId', 'e1');
		fixture.componentRef.setInput('conversations', [
			channel('general', stateOf()),
			direct('ben', stateOf({ isFavorite: true })),
			channel('visited', null)
		]);
		changed = [];
		fixture.componentInstance.stateChanged.subscribe((change) => changed.push(change));
		fixture.detectChanges();
	});

	const element = (): HTMLElement => fixture.nativeElement;
	const all = (test: string): HTMLElement[] =>
		Array.from(element().querySelectorAll<HTMLElement>(`[data-test="${test}"]`));
	const find = (test: string): HTMLElement => {
		const [found] = all(test);
		if (!found) throw new Error(`no [data-test="${test}"]`);
		return found;
	};
	const click = (target: HTMLElement): void => {
		target.click();
		fixture.detectChanges();
	};
	const press = (key: string): void => {
		(document.activeElement as HTMLElement).dispatchEvent(
			new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
		);
		fixture.detectChanges();
	};
	const checked = (): (string | null)[] =>
		Array.from(element().querySelectorAll('[role="menuitemradio"][aria-checked="true"]')).map((item) =>
			item.getAttribute('data-test')
		);

	it('leads to the message search, marked while it is open', () => {
		expect(find('view-search').getAttribute('href')).toBe('/pages/chat/search');
		expect(find('view-search').classList).not.toContain('active');
		fixture.componentRef.setInput('view', 'search');
		fixture.detectChanges();
		expect(find('view-search').classList).toContain('active');
	});

	it('offers to search the messages for what was typed to jump to a conversation', () => {
		const input = find('jump-to') as HTMLInputElement;
		input.value = ' Invoice 12 ';
		input.dispatchEvent(new Event('input'));
		fixture.detectChanges();
		expect(find('search-for').getAttribute('href')).toBe('/pages/chat/search?q=Invoice%2012');
	});

	it("shows a direct conversation's person with their presence", () => {
		expect(element().querySelector('[data-test="conversation-ben"] ngx-chat-person-avatar')).not.toBeNull();
	});

	it("writes the level chosen in a row's menu, and hands the page the new state", () => {
		click(find('row-menu-general'));
		expect(all('row-menu')).toHaveLength(1);
		expect(checked()).toEqual(['notify-all']);

		click(find('notify-mentions'));
		expect(setState).toHaveBeenCalledTimes(1);
		expect(setState).toHaveBeenCalledWith('general', { notifyLevel: ChatNotifyLevelEnum.MENTIONS });
		expect(changed).toEqual([
			{ conversationId: 'general', state: stateOf({ notifyLevel: ChatNotifyLevelEnum.MENTIONS }) }
		]);
		expect(all('row-menu')).toHaveLength(0);
	});

	it('offers the three levels, and writes nothing for the one in use', () => {
		fixture.componentRef.setInput('conversations', [
			channel('general', stateOf({ notifyLevel: ChatNotifyLevelEnum.MUTED }))
		]);
		fixture.detectChanges();
		click(find('row-menu-general'));
		expect(
			Array.from(element().querySelectorAll('[role="menuitemradio"]')).map((item) =>
				item.getAttribute('data-test')
			)
		).toEqual(['notify-all', 'notify-mentions', 'notify-muted']);
		expect(checked()).toEqual(['notify-muted']);
		click(find('notify-muted'));
		expect(setState).not.toHaveBeenCalled();
		expect(all('row-menu')).toHaveLength(0);
	});

	it('says why a level could not be saved, and changes nothing', () => {
		setState.mockReturnValue(
			throwError(() => new HttpErrorResponse({ status: 403, error: { message: 'Not a member' } }))
		);
		click(find('row-menu-general'));
		click(find('notify-muted'));
		expect(toastr.danger).toHaveBeenCalledWith('Not a member');
		expect(changed).toEqual([]);
	});

	it('has no menu for a conversation I am not in', () => {
		expect(all('conversation-visited')).toHaveLength(1);
		expect(all('row-menu-visited')).toHaveLength(0);
	});

	it('opens one menu at a time, also for a favourite that shows in two sections', () => {
		const [favorite, inDirect] = all('row-menu-ben');
		expect(inDirect).toBeDefined();
		click(favorite);
		expect(all('row-menu')).toHaveLength(1);
		expect(favorite.getAttribute('aria-expanded')).toBe('true');
		expect(inDirect.getAttribute('aria-expanded')).toBe('false');
		click(find('row-menu-general'));
		expect(all('row-menu')).toHaveLength(1);
		expect(favorite.getAttribute('aria-expanded')).toBe('false');
	});

	it('works from the keyboard: the level in use has the focus, the arrows move, Escape gives the focus back', () => {
		const trigger = find('row-menu-general');
		click(trigger);
		expect(document.activeElement?.getAttribute('data-test')).toBe('notify-all');
		press('ArrowDown');
		expect(document.activeElement?.getAttribute('data-test')).toBe('notify-mentions');
		press('End');
		press('ArrowDown');
		expect(document.activeElement?.getAttribute('data-test')).toBe('notify-all');
		press('Escape');
		expect(all('row-menu')).toHaveLength(0);
		expect(document.activeElement).toBe(trigger);
		expect(setState).not.toHaveBeenCalled();
	});

	it('closes the menu on a click elsewhere', () => {
		click(find('row-menu-general'));
		click(document.body);
		expect(all('row-menu')).toHaveLength(0);
	});
});
