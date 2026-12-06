import { HttpErrorResponse } from '@angular/common/http';
import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslateService } from '@ngx-translate/core';
import { EMPTY, merge, Subject, timer } from 'rxjs';
import { auditTime, catchError, filter, map, switchMap, takeUntil, tap } from 'rxjs/operators';
import { CHAT_EVENT_NAMES, ChatNotifyLevelEnum, IChatStates } from '@gauzy/contracts';
import { CHAT_BADGE_POLL_MS, CHAT_LIVE_LIST_AUDIT_MS } from '../chat-ui.constants';
import { badgeText } from '../chat-ui.helpers';
import { ChatAvailabilityService, isFinalRefusal } from './chat-availability.service';
import { ChatHint, coalesceReads } from './chat-live';
import { ChatLiveService } from './chat-live.service';
import { ChatPreferencesService } from './chat-preferences.service';
import { ChatSoundService } from './chat-sound.service';
import { ChatUiService } from './chat-ui.service';

/** How many conversations hold unread messages, plus the followed threads with unread replies. */
export function unreadOf(states: IChatStates | null | undefined): number {
	const conversations = (states?.states ?? []).filter(
		(state) => (state.unreadCount ?? 0) > 0 || (state.mentionCount ?? 0) > 0
	).length;
	const threads = (states?.threads ?? []).filter((thread) => (thread.unreadReplies ?? 0) > 0).length;
	return conversations + threads;
}

/** What came in between two reads of my states. */
export interface ChatArrivals {
	/** A new message, mention or followed-thread reply, wherever it is (it lights the sidebar's Chat row). */
	any: boolean;
	/** One of them that I asked to hear about, by its conversation's notify level (it plays the sound). */
	audible: boolean;
	/**
	 * What came in, as every open tab reads it: the conversations and threads that rose, with their counts now (and a
	 * conversation's read position). Tabs that read the same arrival find the same key, so it chimes once.
	 */
	key: string;
}

const NO_ARRIVALS: ChatArrivals = { any: false, audible: false, key: '' };

/**
 * The most each conversation held unread (and mentioning me) at its current read position, and each followed thread
 * held in unread replies: what my own changes can put back. "Mark all read" lowers the counts and keeps the read
 * positions, and its "Undo" puts them back; a count above its ceiling is a message that came in.
 */
export interface ChatCeilings {
	conversations: Map<string, { position: string; unread: number; mentions: number }>;
	threads: Map<string, number>;
}

/**
 * The ceilings after a read: a conversation's are reset when its read position moved. A thread missing from a read
 * (none unread) keeps its ceiling through reads my changes alone asked for ("Mark all read" clears it, its "Undo"
 * brings it back) and loses it on any other read.
 */
export function ceilingsAfter(ceilings: ChatCeilings | null, states: IChatStates, mineOnly: boolean): ChatCeilings {
	const conversations = new Map<string, { position: string; unread: number; mentions: number }>();
	for (const state of states.states ?? []) {
		const id = String(state.conversationId);
		const position = String(state.lastReadMessageId ?? '');
		const before = ceilings?.conversations.get(id);
		const kept = before?.position === position ? before : null;
		conversations.set(id, {
			position,
			unread: Math.max(state.unreadCount ?? 0, kept?.unread ?? 0),
			mentions: Math.max(state.mentionCount ?? 0, kept?.mentions ?? 0)
		});
	}
	const threads = new Map<string, number>(mineOnly ? (ceilings?.threads ?? []) : []);
	for (const thread of states.threads ?? []) {
		const id = String(thread.rootMessageId);
		threads.set(id, Math.max(thread.unreadReplies ?? 0, threads.get(id) ?? 0));
	}
	return { conversations, threads };
}

/**
 * What came in between two reads of my states, conversation by conversation and thread by thread, never from the
 * totals: reading one conversation while another gets a message lowers the total yet is an arrival.
 *
 * A conversation has something new when its own unread or mention count rose while nothing of mine moved it: its
 * read position (`lastReadMessageId`) and its notify level are the same in both reads. Reading it, "Mark unread"
 * (which moves the read position back) and changing its level (an unmute shows what was already waiting) are mine,
 * not arrivals. A conversation that was not there before arrives with whatever it holds unread.
 *
 * A followed thread has something new when its unread replies rose (it is listed only while it holds some).
 *
 * Which arrivals sound follows the conversation's level: all of them where I hear everything; only a mention where I
 * hear mentions, so a thread reply there stays silent (the states do not say whether a reply mentions me, and a reply
 * kept in its thread is not counted as a mention); nothing where I muted it.
 *
 * With `ceilings` (a read my own changes alone asked for), a count has to rise above what my changes can put back
 * ({@link ChatCeilings}) as well: "Undo" of "Mark all read" is no arrival, a message that came in meanwhile is.
 */
export function arrivalsBetween(
	before: IChatStates | null | undefined,
	after: IChatStates | null | undefined,
	ceilings?: ChatCeilings | null
): ChatArrivals {
	if (!before || !after) return NO_ARRIVALS;
	let any = false;
	let audible = false;
	const keys: string[] = [];
	const levelOf = (state: { notifyLevel?: ChatNotifyLevelEnum | null } | undefined) =>
		state?.notifyLevel ?? ChatNotifyLevelEnum.ALL;

	const earlier = new Map((before.states ?? []).map((state) => [String(state.conversationId), state]));
	const levels = new Map<string, ChatNotifyLevelEnum>();
	for (const state of after.states ?? []) {
		const id = String(state.conversationId);
		const level = levelOf(state);
		levels.set(id, level);
		const previous = earlier.get(id);
		let message = false;
		let mention = false;
		if (!previous) {
			message = (state.unreadCount ?? 0) > 0;
			mention = (state.mentionCount ?? 0) > 0;
		} else if (
			levelOf(previous) === level &&
			String(previous.lastReadMessageId ?? '') === String(state.lastReadMessageId ?? '')
		) {
			const ceiling = ceilings?.conversations.get(id);
			const reach = ceiling?.position === String(state.lastReadMessageId ?? '') ? ceiling : null;
			message = (state.unreadCount ?? 0) > Math.max(previous.unreadCount ?? 0, reach?.unread ?? 0);
			mention = (state.mentionCount ?? 0) > Math.max(previous.mentionCount ?? 0, reach?.mentions ?? 0);
		}
		if (message || mention) {
			any = true;
			keys.push(`c:${id}:${state.unreadCount ?? 0}:${state.mentionCount ?? 0}:${state.lastReadMessageId ?? ''}`);
		}
		if (
			(level === ChatNotifyLevelEnum.ALL && (message || mention)) ||
			(level === ChatNotifyLevelEnum.MENTIONS && mention)
		)
			audible = true;
	}

	const earlierReplies = new Map(
		(before.threads ?? []).map((thread) => [String(thread.rootMessageId), thread.unreadReplies ?? 0])
	);
	for (const thread of after.threads ?? []) {
		const id = String(thread.rootMessageId);
		const reach = Math.max(earlierReplies.get(id) ?? 0, ceilings?.threads.get(id) ?? 0);
		if ((thread.unreadReplies ?? 0) <= reach) continue;
		any = true;
		keys.push(`t:${id}:${thread.unreadReplies ?? 0}`);
		if ((levels.get(String(thread.conversationId)) ?? ChatNotifyLevelEnum.ALL) === ChatNotifyLevelEnum.ALL)
			audible = true;
	}
	return { any, audible, key: keys.sort().join('|') };
}

/** The chat events that can move the count: my state, a message created or deleted, a thread, a membership. */
const BADGE_EVENTS = new Set<string>([
	CHAT_EVENT_NAMES.MEMBER_STATE_CHANGED,
	CHAT_EVENT_NAMES.MESSAGE_CREATED,
	CHAT_EVENT_NAMES.MESSAGE_DELETED,
	CHAT_EVENT_NAMES.THREAD_CHANGED,
	CHAT_EVENT_NAMES.CONVERSATION_CHANGED
]);

/** Whether a chat event can change how many conversations and threads hold something unread. */
export function movesBadge(hint: Pick<ChatHint, 'name'>): boolean {
	return BADGE_EVENTS.has(hint.name);
}

/**
 * How many of my conversations and followed threads hold something unread, for every place that tells me about new
 * messages away from them: the header's chat icon and the Chat entry of the sidebar. One read serves them all.
 */
@Injectable({ providedIn: 'root' })
export class ChatUnreadService {
	private readonly api = inject(ChatUiService);
	private readonly live = inject(ChatLiveService);
	private readonly availability = inject(ChatAvailabilityService);
	private readonly translate = inject(TranslateService);
	private readonly sound = inject(ChatSoundService);
	private readonly preferences = inject(ChatPreferencesService);
	private readonly destroyRef = inject(DestroyRef);
	/** A final refusal (the chat went away for this scope) stops the reads until the scope changes. */
	private readonly refused$ = new Subject<void>();
	private started = false;

	/** How many conversations and threads hold something unread. */
	readonly count = signal(0);
	/** The count as a badge shows it: empty for none (or while the counts are turned off), `99+` above 99. */
	readonly text = computed(() => (this.preferences.counts() ? badgeText(this.count()) : ''));
	/**
	 * How many times something new came in since the app opened: one more each time a read finds an arrival since the
	 * read before it in the same scope ({@link arrivalsBetween}). The first read of a scope (what was already waiting)
	 * does not count.
	 */
	readonly arrivals = signal(0);

	/**
	 * The sidebar's mark for the Chat entry: the count (empty while nothing is unread, so nothing shows) and `flash`,
	 * which moves on each arrival so the row lights up for a moment.
	 */
	navBadge(): { text: string; label: string; flash: number } {
		const text = this.text();
		const label = text ? this.translate.instant('CHAT.BADGE_LABEL', { count: this.count() }) : '';
		return { text, label, flash: this.arrivals() };
	}

	/**
	 * Reads my states, anew for every scope the chat is served in: at once, after every write of the page, when a chat
	 * event that moves the count arrives (live; a burst is read once), after a reconnect, and on a timer as the fallback.
	 * Unlike the page's own lists, it reads while the tab is hidden too: the chime is how a person working in another
	 * tab or app learns a message came in. Only the first call starts; later ones do nothing.
	 */
	start(): void {
		if (this.started) return;
		this.started = true;
		this.availability.scope$
			.pipe(
				switchMap((scope) => {
					this.count.set(0);
					if (!scope) return EMPTY;
					// What the last read of this scope found; null before its first (what was already waiting is no arrival).
					let last: IChatStates | null = null;
					// What my own changes can put back, from every read of this scope ({@link ChatCeilings}).
					let ceilings: ChatCeilings | null = null;
					// What asked for the next read: my own state changes (a write of the page, or my member state changing,
					// from this tab or another) and anything else (a message, a thread, a membership, the timer, a
					// reconnect). In a read asked for by my changes alone, a count must also rise above its ceiling:
					// "Undo" of "Mark all read" puts the unread counts back with the same read positions, and "Mark unread"
					// of a conversation never read leaves its position unset, and neither is a message that came in; a
					// message that reached the server before the read still is one.
					let mine = false;
					let other = false;
					const events$ = this.live.hints$.pipe(
						filter((hint) => movesBadge(hint)),
						tap((hint) => {
							if (hint.name === CHAT_EVENT_NAMES.MEMBER_STATE_CHANGED) mine = true;
							else other = true;
						}),
						auditTime(CHAT_LIVE_LIST_AUDIT_MS)
					);
					const writes$ = this.api.changed$.pipe(tap(() => (mine = true)));
					// A plain timer, not `live.ticks`: those stop while the tab is hidden.
					const ticks$ = timer(CHAT_BADGE_POLL_MS, CHAT_BADGE_POLL_MS);
					const others$ = merge(timer(0), ticks$, this.live.catchUp$).pipe(tap(() => (other = true)));
					return merge(others$, writes$, events$).pipe(
						// A read under way finishes; triggers meanwhile ask for one more after it.
						coalesceReads(() => {
							const mineOnly = mine && !other;
							mine = other = false;
							return this.readStates().pipe(map((states) => ({ states, mineOnly })));
						}),
						takeUntil(this.refused$),
						tap(({ states, mineOnly }) => {
							const found = arrivalsBetween(last, states, mineOnly ? ceilings : null);
							last = states;
							ceilings = ceilingsAfter(ceilings, states, mineOnly);
							// Only while the flash is on: turning it back on then never lights the row for what came in meanwhile.
							if (found.any && this.preferences.flash()) this.arrivals.update((n) => n + 1);
							if (found.audible) this.sound.received(found.key);
						}),
						map(({ states }) => states)
					);
				}),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((states) => this.count.set(unreadOf(states)));
	}

	private readStates() {
		return this.api.states().pipe(
			catchError((error: HttpErrorResponse) => {
				if (isFinalRefusal(error)) {
					this.count.set(0);
					this.refused$.next();
				}
				return EMPTY;
			})
		);
	}
}
