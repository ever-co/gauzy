// The ui-core barrel boots half the app (and needs packages this spec does not): what the chat names from it is doubled.
jest.mock('@gauzy/ui-core/core', () => ({
	RealtimeSocketService: class RealtimeSocketService {},
	Store: class Store {}
}));
import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject, NEVER, of, Subject, throwError } from 'rxjs';
import { CHAT_EVENT_NAMES, IChatStates } from '@gauzy/contracts';
import { CHAT_BADGE_POLL_MS, CHAT_LIVE_LIST_AUDIT_MS } from '../chat-ui.constants';
import { ChatAvailabilityService, ChatScope } from './chat-availability.service';
import { ChatLiveService } from './chat-live.service';
import { CHAT_PREFERENCES_STORAGE_KEY, ChatPreferencesService } from './chat-preferences.service';
import { ChatSoundService } from './chat-sound.service';
import { ChatUiService } from './chat-ui.service';
import { arrivalKeys, arrivalsBetween, ChatUnreadService } from './chat-unread.service';

describe('ChatUnreadService', () => {
	const unread = (count: number): IChatStates =>
		({
			states: Array.from({ length: count }, (_, i) => ({
				conversationId: `c${i}`,
				unreadCount: 1,
				mentionCount: 0
			})),
			threads: []
		}) as never;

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
		const hints$ = new Subject<object>();
		const mode$ = new BehaviorSubject<'live' | 'fallback'>('live');
		const api = { states: jest.fn(() => of(unread(2))), changed$ };
		const sound = { received: jest.fn() };
		TestBed.configureTestingModule({
			providers: [
				{ provide: ChatUiService, useValue: api },
				{ provide: ChatAvailabilityService, useValue: { scope$ } },
				{ provide: ChatLiveService, useValue: { hints$, mode$, catchUp$: NEVER, ticks: () => NEVER } },
				{ provide: ChatSoundService, useValue: sound },
				{
					provide: TranslateService,
					useValue: { instant: (_key: string, params: { count: number }) => `Chat: ${params.count} unread` }
				}
			]
		});
		/** A chat event that something came in (a message created), read once its burst is over. */
		const incoming = (name: string = CHAT_EVENT_NAMES.MESSAGE_CREATED) => {
			hints$.next({ name });
			jest.advanceTimersByTime(CHAT_LIVE_LIST_AUDIT_MS);
		};
		return { service: TestBed.inject(ChatUnreadService), api, scope$, changed$, sound, incoming, hints$, mode$ };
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
		const { service, api, scope$, incoming } = setUp();
		service.start();
		tick();
		// The first read (two unread waiting) is not an arrival.
		expect(service.arrivals()).toBe(0);

		// A second message in a conversation already unread: the count stays, the arrival counts.
		api.states.mockReturnValue(
			of({
				states: [
					{ conversationId: 'c0', unreadCount: 2, mentionCount: 0 },
					{ conversationId: 'c1', unreadCount: 1, mentionCount: 0 }
				],
				threads: []
			} as never)
		);
		incoming();
		expect(service.count()).toBe(2);
		expect(service.arrivals()).toBe(1);
		expect(service.navBadge().flash).toBe(1);

		// Reading them lowers the total: no arrival.
		api.states.mockReturnValue(of(unread(0)));
		incoming();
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
		const { service, api, sound, incoming } = setUp();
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
		incoming();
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
		incoming();
		expect(sound.received).toHaveBeenCalledTimes(1);
		api.states.mockReturnValue(
			states(
				{ conversationId: 'all', notifyLevel: 'all', unreadCount: 1, mentionCount: 0 },
				{ conversationId: 'mentions', notifyLevel: 'mentions', unreadCount: 2, mentionCount: 1 },
				{ conversationId: 'muted', notifyLevel: 'muted', unreadCount: 5, mentionCount: 1 }
			)
		);
		incoming();
		expect(sound.received).toHaveBeenCalledTimes(2);
	});

	it('finds no arrival in a read that only my own changes asked for (Undo of "Mark all read", "Mark unread" of a conversation never read)', () => {
		const { service, api, changed$, sound, incoming } = setUp();
		const one = (unreadCount: number, lastReadMessageId: string | null) =>
			of({
				states: [{ conversationId: 'c0', notifyLevel: 'all', unreadCount, mentionCount: 0, lastReadMessageId }],
				threads: []
			} as never);
		api.states.mockReturnValue(one(3, 'm1'));
		service.start();
		tick();

		// "Mark all read", then its Undo: the counts come back with the same read position.
		api.states.mockReturnValue(one(0, 'm1'));
		changed$.next();
		api.states.mockReturnValue(one(3, 'm1'));
		changed$.next();
		// A conversation never read: "Mark all read" in another tab keeps its position unset, and "Mark unread" puts
		// its count back.
		api.states.mockReturnValue(one(4, null));
		incoming(CHAT_EVENT_NAMES.MEMBER_STATE_CHANGED);
		api.states.mockReturnValue(one(0, null));
		incoming(CHAT_EVENT_NAMES.MEMBER_STATE_CHANGED);
		api.states.mockReturnValue(one(4, null));
		incoming(CHAT_EVENT_NAMES.MEMBER_STATE_CHANGED);
		expect(service.arrivals()).toBe(0);
		expect(sound.received).not.toHaveBeenCalled();

		// A message that comes in is still one, and my write right after it adds none.
		api.states.mockReturnValue(one(5, null));
		incoming();
		changed$.next();
		expect(service.arrivals()).toBe(1);
		expect(sound.received).toHaveBeenCalledTimes(1);
	});

	describe('a read my own change asked for', () => {
		const one = (unreadCount: number, lastReadMessageId = 'm1'): IChatStates =>
			({
				states: [{ conversationId: 'c0', notifyLevel: 'all', unreadCount, mentionCount: 0, lastReadMessageId }],
				threads: []
			}) as never;
		const created = (messageId: string) => ({
			name: CHAT_EVENT_NAMES.MESSAGE_CREATED,
			conversationId: 'c0',
			messageId,
			threadRootId: null
		});

		it('counts a message whose event comes only after the answer, which already held it', () => {
			const { service, api, changed$, sound, hints$ } = setUp();
			api.states.mockReturnValue(of(one(3)));
			service.start();
			tick();
			// A favourite changed: my own read, whose answer already holds a message that just came in.
			api.states.mockReturnValue(of(one(4)));
			changed$.next();
			expect(service.arrivals()).toBe(0);

			hints$.next(created('m9'));
			jest.advanceTimersByTime(CHAT_LIVE_LIST_AUDIT_MS);

			expect(service.arrivals()).toBe(1);
			expect(sound.received).toHaveBeenCalledWith(['m:m9']);
		});

		it('takes no message of mine, sent just after "Undo", for an arrival', () => {
			const { service, api, changed$, sound, hints$ } = setUp();
			api.states.mockReturnValue(of(one(3)));
			service.start();
			tick();
			api.states.mockReturnValue(of(one(0)));
			changed$.next(); // "Mark all read"
			api.states.mockReturnValue(of(one(3)));
			changed$.next(); // its "Undo"

			// Sending reads the conversation up to my message.
			api.states.mockReturnValue(of(one(0, 'm10')));
			hints$.next(created('m10'));
			jest.advanceTimersByTime(CHAT_LIVE_LIST_AUDIT_MS);

			expect(service.arrivals()).toBe(0);
			expect(sound.received).not.toHaveBeenCalled();
		});

		it('takes no message of mine for the message an earlier answer held, however late that answer comes', () => {
			const { service, api, changed$, sound, hints$, incoming } = setUp();
			api.states.mockReturnValue(of(one(3)));
			service.start();
			tick();
			api.states.mockReturnValue(of(one(0)));
			changed$.next(); // "Mark all read"
			api.states.mockReturnValue(of(one(3)));
			changed$.next(); // its "Undo"

			// A read someone's thread change asked for is under way when I send a message; its answer, from before my
			// message, comes after.
			const answer = new Subject<IChatStates>();
			api.states.mockReturnValue(answer);
			incoming(CHAT_EVENT_NAMES.THREAD_CHANGED);
			hints$.next({ ...created('m10'), authorUserId: 'u1' });
			answer.next(one(3));
			answer.complete();
			api.states.mockReturnValue(of(one(0, 'm10')));
			jest.advanceTimersByTime(CHAT_LIVE_LIST_AUDIT_MS);

			expect(service.arrivals()).toBe(0);
			expect(sound.received).not.toHaveBeenCalled();
		});

		it('does not sound a held rise of a conversation muted before its message event came', () => {
			const { service, api, changed$, sound, hints$ } = setUp();
			api.states.mockReturnValue(of(one(3)));
			service.start();
			tick();
			api.states.mockReturnValue(of(one(4)));
			changed$.next(); // my own read, already holding someone's message
			const muted = { states: [{ ...one(4).states[0], notifyLevel: 'muted' }], threads: [] } as never;
			api.states.mockReturnValue(of(muted));
			changed$.next(); // I mute the conversation

			hints$.next(created('m9'));
			jest.advanceTimersByTime(CHAT_LIVE_LIST_AUDIT_MS);

			expect(sound.received).not.toHaveBeenCalled();
		});

		it('names a later rise that no new message explains by its counts, not by an earlier message', () => {
			const { service, api, changed$, sound, hints$ } = setUp();
			api.states.mockReturnValue(of(one(0)));
			service.start();
			tick();
			api.states.mockReturnValue(of(one(1)));
			hints$.next(created('m5'));
			jest.advanceTimersByTime(CHAT_LIVE_LIST_AUDIT_MS);
			expect(sound.received).toHaveBeenLastCalledWith(['m:m5']);

			api.states.mockReturnValue(of(one(0, 'm5')));
			changed$.next(); // I read it
			// A rise no event names (a missed event): the poll finds it.
			api.states.mockReturnValue(of(one(1, 'm5')));
			jest.advanceTimersByTime(CHAT_BADGE_POLL_MS);

			expect(service.arrivals()).toBe(2);
			expect(sound.received).toHaveBeenLastCalledWith(['c:c0:1:0:m5']);
		});

		it('counts when a message comes in while it runs, named by that message for the chime', () => {
			const { service, api, changed$, sound, hints$ } = setUp();
			api.states.mockReturnValue(of(one(3)));
			service.start();
			tick();
			api.states.mockReturnValue(of(one(0)));
			changed$.next(); // "Mark all read"

			// Its "Undo": the read is under way when someone's message comes in, and its answer holds that message.
			const answer = new Subject<IChatStates>();
			api.states.mockReturnValue(answer);
			changed$.next();
			hints$.next({
				name: CHAT_EVENT_NAMES.MESSAGE_CREATED,
				conversationId: 'c0',
				messageId: 'm9',
				threadRootId: null
			});
			answer.next(one(4));
			answer.complete();

			expect(service.arrivals()).toBe(1);
			expect(sound.received).toHaveBeenCalledTimes(1);
			expect(sound.received).toHaveBeenCalledWith(['m:m9']);
		});

		it('counts without live events (polling), so a message that came in since the last poll is never lost', () => {
			const { service, api, changed$, sound, mode$ } = setUp();
			mode$.next('fallback');
			api.states.mockReturnValue(of(one(3)));
			service.start();
			tick();
			api.states.mockReturnValue(of(one(4)));
			changed$.next();

			expect(service.arrivals()).toBe(1);
			expect(sound.received).toHaveBeenCalledWith(['c:c0:4:0:m1']);
		});
	});

	it('hides the counts while they are turned off, and does not flash while the flash is off', () => {
		const { service, api, incoming } = setUp();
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
		incoming();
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

		it('names each arrival by the newest message the chat events named in it, else by its counts', () => {
			const risen = [
				{ conversationId: 'a', threadRootId: null, key: 'c:a:2:0:m1', audible: true },
				{ conversationId: 'a', threadRootId: 'root', key: 't:root:1', audible: true },
				{ conversationId: 'b', threadRootId: null, key: 'c:b:1:0:m1', audible: true }
			];
			const hint = (messageId: string, conversationId: string, threadRootId: string | null = null) =>
				({
					name: CHAT_EVENT_NAMES.MESSAGE_CREATED,
					eventId: messageId,
					conversationId,
					messageId,
					threadRootId,
					change: null
				}) as never;
			expect(arrivalKeys(risen, [hint('m2', 'a'), hint('m3', 'a'), hint('r1', 'a', 'root')])).toEqual([
				'c:b:1:0:m1',
				'm:m3',
				'm:r1'
			]);
			expect(arrivalKeys(risen, [])).toEqual(['c:a:2:0:m1', 'c:b:1:0:m1', 't:root:1']);
		});

		it('finds nothing on the first read: what was already waiting is no arrival', () => {
			expect(arrivalsBetween(null, states([conversation('a', 5)]))).toMatchObject({ any: false, audible: false });
		});

		it('takes "Mark unread" (the read position moved back) for mine, not for a new message', () => {
			const before = states([conversation('a', 0, { lastReadMessageId: 'm9' })]);
			const after = states([conversation('a', 4, { lastReadMessageId: 'm5' })]);
			expect(arrivalsBetween(before, after)).toMatchObject({ any: false, audible: false });
		});

		it('finds a new message in one conversation while I read five in another (the total fell)', () => {
			const before = states([conversation('a', 5, { lastReadMessageId: 'm1' }), conversation('b', 0)]);
			const after = states([conversation('a', 0, { lastReadMessageId: 'm6' }), conversation('b', 1)]);
			expect(arrivalsBetween(before, after)).toMatchObject({ any: true, audible: true });
		});

		it('takes an unmute for mine, and still sounds for the next message', () => {
			const muted = states([conversation('a', 5, { notifyLevel: 'muted' })]);
			const unmuted = states([conversation('a', 5)]);
			expect(arrivalsBetween(muted, unmuted)).toMatchObject({ any: false, audible: false });
			expect(arrivalsBetween(unmuted, states([conversation('a', 6)]))).toMatchObject({
				any: true,
				audible: true
			});
		});

		it('sounds for a followed thread reply only where I hear every message of its conversation', () => {
			const reply = (conversationId: string, unreadReplies: number) => ({
				rootMessageId: `r-${conversationId}`,
				conversationId,
				unreadReplies
			});
			const levels = [
				conversation('all', 0),
				conversation('mentions', 0, { notifyLevel: 'mentions' }),
				conversation('muted', 0, { notifyLevel: 'muted' })
			];
			const before = states(levels, []);
			expect(arrivalsBetween(before, states(levels, [reply('all', 1)]))).toMatchObject({
				any: true,
				audible: true
			});
			expect(arrivalsBetween(before, states(levels, [reply('mentions', 1)]))).toMatchObject({
				any: true,
				audible: false
			});
			expect(arrivalsBetween(before, states(levels, [reply('muted', 1)]))).toMatchObject({
				any: true,
				audible: false
			});
			// Fewer unread replies (I read some): nothing new.
			expect(arrivalsBetween(states(levels, [reply('all', 3)]), states(levels, [reply('all', 1)]))).toMatchObject(
				{ any: false, audible: false }
			);
		});
	});
});
