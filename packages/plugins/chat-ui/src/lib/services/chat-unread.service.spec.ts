// The ui-core barrel boots half the app (and needs packages this spec does not): what the chat names from it is doubled.
jest.mock('@gauzy/ui-core/core', () => ({ RealtimeSocketService: class RealtimeSocketService {}, Store: class Store {} }));
import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject, NEVER, of, Subject, throwError } from 'rxjs';
import { IChatStates } from '@gauzy/contracts';
import { ChatAvailabilityService, ChatScope } from './chat-availability.service';
import { ChatLiveService } from './chat-live.service';
import { CHAT_PREFERENCES_STORAGE_KEY, ChatPreferencesService } from './chat-preferences.service';
import { ChatSoundService } from './chat-sound.service';
import { ChatUiService } from './chat-ui.service';
import { arrivalsBetween, ChatUnreadService } from './chat-unread.service';

describe('ChatUnreadService', () => {
	const unread = (count: number): IChatStates =>
		({ states: Array.from({ length: count }, (_, i) => ({ conversationId: `c${i}`, unreadCount: 1, mentionCount: 0 })), threads: [] }) as never;

	beforeEach(() => jest.useFakeTimers());
	afterEach(() => {
		jest.useRealTimers();
		localStorage.removeItem(CHAT_PREFERENCES_STORAGE_KEY);
	});

	/** The first read of a scope waits for `timer(0)`. */
	const tick = () => jest.advanceTimersByTime(0);

	function setUp() {
		const scope$ = new BehaviorSubject<ChatScope | null>({ userId: 'u1', organizationId: 'o1' });
		const changed$ = new Subject<void>();
		const api = { states: jest.fn(() => of(unread(2))), changed$ };
		const sound = { received: jest.fn() };
		TestBed.configureTestingModule({
			providers: [
				{ provide: ChatUiService, useValue: api },
				{ provide: ChatAvailabilityService, useValue: { scope$ } },
				{ provide: ChatLiveService, useValue: { hints$: NEVER, catchUp$: NEVER, ticks: () => NEVER } },
				{ provide: ChatSoundService, useValue: sound },
				{ provide: TranslateService, useValue: { instant: (_key: string, params: { count: number }) => `Chat: ${params.count} unread` } }
			]
		});
		return { service: TestBed.inject(ChatUnreadService), api, scope$, changed$, sound };
	}

	it('reads the count once started, again after a write, and starts only once', () => {
		const { service, api, changed$ } = setUp();
		expect(service.navBadge().text).toBe('');

		service.start();
		service.start();
		tick();
		expect(api.states).toHaveBeenCalledTimes(1);
		expect(service.count()).toBe(2);
		expect(service.navBadge()).toEqual({ text: '2', label: 'Chat: 2 unread', flash: 0 });

		api.states.mockReturnValue(of(unread(0)));
		changed$.next();
		expect(api.states).toHaveBeenCalledTimes(2);
		expect(service.navBadge().text).toBe('');
	});

	it('counts an arrival each time a read finds more unread messages, not what was already waiting', () => {
		const { service, api, changed$, scope$ } = setUp();
		service.start();
		tick();
		// The first read (two unread waiting) is not an arrival.
		expect(service.arrivals()).toBe(0);

		// A second message in a conversation already unread: the count stays, the arrival counts.
		api.states.mockReturnValue(of({ states: [{ conversationId: 'c0', unreadCount: 2, mentionCount: 0 }, { conversationId: 'c1', unreadCount: 1, mentionCount: 0 }], threads: [] } as never));
		changed$.next();
		expect(service.count()).toBe(2);
		expect(service.arrivals()).toBe(1);
		expect(service.navBadge().flash).toBe(1);

		// Reading them lowers the total: no arrival.
		api.states.mockReturnValue(of(unread(0)));
		changed$.next();
		expect(service.arrivals()).toBe(1);

		// Another organization: its first read is what was waiting there.
		api.states.mockReturnValue(of(unread(4)));
		scope$.next({ userId: 'u1', organizationId: 'o2' });
		tick();
		expect(service.arrivals()).toBe(1);
	});

	it('clears the count when the user signs out, and when the chat is refused for good', () => {
		const { service, api, scope$ } = setUp();
		service.start();
		tick();
		expect(service.count()).toBe(2);

		scope$.next(null);
		expect(service.count()).toBe(0);

		api.states.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 404 })));
		scope$.next({ userId: 'u2', organizationId: 'o1' });
		tick();
		expect(api.states).toHaveBeenCalledTimes(2);
		expect(service.count()).toBe(0);
	});

	it('chimes for a new message I want to hear, never for one in a muted conversation or a mentions-only one without a mention', () => {
		const { service, api, changed$, sound } = setUp();
		const states = (...list: object[]) => of({ states: list, threads: [] } as never);
		api.states.mockReturnValue(
			states(
				{ conversationId: 'all', notifyLevel: 'all', unreadCount: 0, mentionCount: 0 },
				{ conversationId: 'mentions', notifyLevel: 'mentions', unreadCount: 0, mentionCount: 0 },
				{ conversationId: 'muted', notifyLevel: 'muted', unreadCount: 0, mentionCount: 0 }
			)
		);
		service.start();
		tick();
		expect(sound.received).not.toHaveBeenCalled();

		// In a muted conversation, and a plain message where I hear only mentions: silent (the row still flashes).
		api.states.mockReturnValue(
			states(
				{ conversationId: 'all', notifyLevel: 'all', unreadCount: 0, mentionCount: 0 },
				{ conversationId: 'mentions', notifyLevel: 'mentions', unreadCount: 1, mentionCount: 0 },
				{ conversationId: 'muted', notifyLevel: 'muted', unreadCount: 5, mentionCount: 1 }
			)
		);
		changed$.next();
		expect(sound.received).not.toHaveBeenCalled();
		expect(service.arrivals()).toBe(1);

		// A mention where I hear mentions, then a message where I hear all: one chime each.
		api.states.mockReturnValue(
			states(
				{ conversationId: 'all', notifyLevel: 'all', unreadCount: 0, mentionCount: 0 },
				{ conversationId: 'mentions', notifyLevel: 'mentions', unreadCount: 2, mentionCount: 1 },
				{ conversationId: 'muted', notifyLevel: 'muted', unreadCount: 5, mentionCount: 1 }
			)
		);
		changed$.next();
		expect(sound.received).toHaveBeenCalledTimes(1);
		api.states.mockReturnValue(
			states(
				{ conversationId: 'all', notifyLevel: 'all', unreadCount: 1, mentionCount: 0 },
				{ conversationId: 'mentions', notifyLevel: 'mentions', unreadCount: 2, mentionCount: 1 },
				{ conversationId: 'muted', notifyLevel: 'muted', unreadCount: 5, mentionCount: 1 }
			)
		);
		changed$.next();
		expect(sound.received).toHaveBeenCalledTimes(2);
	});

	it('hides the counts while they are turned off, and does not flash while the flash is off', () => {
		const { service, api, changed$ } = setUp();
		const preferences = TestBed.inject(ChatPreferencesService);
		service.start();
		tick();
		expect(service.text()).toBe('2');

		preferences.set('counts', false);
		expect(service.text()).toBe('');
		expect(service.navBadge().text).toBe('');
		expect(service.count()).toBe(2);

		preferences.set('flash', false);
		api.states.mockReturnValue(of(unread(3)));
		changed$.next();
		expect(service.arrivals()).toBe(0);
	});

	describe('what came in between two reads', () => {
		const conversation = (id: string, unreadCount: number, extra: object = {}) => ({
			conversationId: id,
			notifyLevel: 'all',
			unreadCount,
			mentionCount: 0,
			lastReadMessageId: 'm1',
			...extra
		});
		const states = (list: object[], threads: object[] = []) => ({ states: list, threads }) as never;

		it('finds nothing on the first read: what was already waiting is no arrival', () => {
			expect(arrivalsBetween(null, states([conversation('a', 5)]))).toEqual({ any: false, audible: false });
		});

		it('takes "Mark unread" (the read position moved back) for mine, not for a new message', () => {
			const before = states([conversation('a', 0, { lastReadMessageId: 'm9' })]);
			const after = states([conversation('a', 4, { lastReadMessageId: 'm5' })]);
			expect(arrivalsBetween(before, after)).toEqual({ any: false, audible: false });
		});

		it('finds a new message in one conversation while I read five in another (the total fell)', () => {
			const before = states([conversation('a', 5, { lastReadMessageId: 'm1' }), conversation('b', 0)]);
			const after = states([conversation('a', 0, { lastReadMessageId: 'm6' }), conversation('b', 1)]);
			expect(arrivalsBetween(before, after)).toEqual({ any: true, audible: true });
		});

		it('takes an unmute for mine, and still sounds for the next message', () => {
			const muted = states([conversation('a', 5, { notifyLevel: 'muted' })]);
			const unmuted = states([conversation('a', 5)]);
			expect(arrivalsBetween(muted, unmuted)).toEqual({ any: false, audible: false });
			expect(arrivalsBetween(unmuted, states([conversation('a', 6)]))).toEqual({ any: true, audible: true });
		});

		it('sounds for a followed thread reply only where I hear every message of its conversation', () => {
			const reply = (conversationId: string, unreadReplies: number) => ({ rootMessageId: `r-${conversationId}`, conversationId, unreadReplies });
			const levels = [conversation('all', 0), conversation('mentions', 0, { notifyLevel: 'mentions' }), conversation('muted', 0, { notifyLevel: 'muted' })];
			const before = states(levels, []);
			expect(arrivalsBetween(before, states(levels, [reply('all', 1)]))).toEqual({ any: true, audible: true });
			expect(arrivalsBetween(before, states(levels, [reply('mentions', 1)]))).toEqual({ any: true, audible: false });
			expect(arrivalsBetween(before, states(levels, [reply('muted', 1)]))).toEqual({ any: true, audible: false });
			// Fewer unread replies (I read some): nothing new.
			expect(arrivalsBetween(states(levels, [reply('all', 3)]), states(levels, [reply('all', 1)]))).toEqual({ any: false, audible: false });
		});
	});
});
