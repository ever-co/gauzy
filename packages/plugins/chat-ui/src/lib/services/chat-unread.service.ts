import { HttpErrorResponse } from '@angular/common/http';
import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslateService } from '@ngx-translate/core';
import { EMPTY, merge, Subject, timer } from 'rxjs';
import { auditTime, catchError, filter, ignoreElements, map, switchMap, takeUntil, tap } from 'rxjs/operators';
import { CHAT_EVENT_NAMES, ChatNotifyLevelEnum, IChatStates } from '@gauzy/contracts';
import { CHAT_BADGE_POLL_MS, CHAT_LIVE_LIST_AUDIT_MS } from '../chat-ui.constants';
import { CHIME_SAME_ARRIVAL_MS } from './chat-sound.service';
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
	/** The conversations and followed threads that rose. */
	risen: ChatRisen[];
}

/** A conversation, or a followed thread of it, that rose between two reads. */
export interface ChatRisen {
	conversationId: string;
	/** The thread's root message; null for the conversation itself. */
	threadRootId: string | null;
	/** It as every open tab reads it without a message to name: its counts now (and the conversation's read position). */
	key: string;
}

const NO_ARRIVALS: ChatArrivals = { any: false, audible: false, risen: [] };

/**
 * One key per arrival, the same in every open tab, so each chimes once per browser: the newest message created in it
 * that the chat events named (`m:<id>`, which never repeats), or else its counts now ({@link ChatRisen.key}), as a
 * tab without live events reads it.
 */
export function arrivalKeys(risen: readonly ChatRisen[], created: readonly ChatHint[]): string[] {
	const keys = risen.map((item) => {
		let newest: ChatHint | undefined;
		for (const hint of created) {
			const same = item.threadRootId
				? String(hint.threadRootId ?? '') === item.threadRootId
				: String(hint.conversationId ?? '') === item.conversationId && !hint.threadRootId;
			if (same) newest = hint;
		}
		return newest?.messageId ? `m:${newest.messageId}` : item.key;
	});
	return [...new Set(keys)].sort();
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
 */
export function arrivalsBetween(
	before: IChatStates | null | undefined,
	after: IChatStates | null | undefined
): ChatArrivals {
	if (!before || !after) return NO_ARRIVALS;
	let any = false;
	let audible = false;
	const risen: ChatRisen[] = [];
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
			message = (state.unreadCount ?? 0) > (previous.unreadCount ?? 0);
			mention = (state.mentionCount ?? 0) > (previous.mentionCount ?? 0);
		}
		if (message || mention) {
			any = true;
			const key = `c:${id}:${state.unreadCount ?? 0}:${state.mentionCount ?? 0}:${state.lastReadMessageId ?? ''}`;
			risen.push({ conversationId: id, threadRootId: null, key });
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
		if ((thread.unreadReplies ?? 0) <= (earlierReplies.get(id) ?? 0)) continue;
		any = true;
		const key = `t:${id}:${thread.unreadReplies ?? 0}`;
		risen.push({ conversationId: String(thread.conversationId), threadRootId: id, key });
		if ((levels.get(String(thread.conversationId)) ?? ChatNotifyLevelEnum.ALL) === ChatNotifyLevelEnum.ALL)
			audible = true;
	}
	return { any, audible, risen };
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
					// What asked for the next read: my own state changes (a write of the page, or my member state changing,
					// from this tab or another) and anything else (a message, a thread, a membership, the timer, a
					// reconnect). While the chat events are live, a read my changes alone asked for finds no arrival:
					// "Undo" of "Mark all read" puts the unread counts back with the same read positions, and "Mark unread"
					// of a conversation never read leaves its position unset, and neither is a message that came in. Anything
					// else that comes in while that read runs makes it count: the read may already hold that message. With no
					// live events (polling), every read counts, so a message that came in since the last poll is never lost.
					let mine = false;
					let other = false;
					let live = false;
					// The messages created lately, as the chat events named them: they name each arrival for the chime.
					let created: Array<ChatHint & { at: number }> = [];
					const events$ = this.live.hints$.pipe(
						filter((hint) => movesBadge(hint)),
						tap((hint) => {
							if (hint.name === CHAT_EVENT_NAMES.MEMBER_STATE_CHANGED) mine = true;
							else other = true;
							if (hint.name === CHAT_EVENT_NAMES.MESSAGE_CREATED && hint.messageId) {
								const now = Date.now();
								created = [
									...created.filter((item) => now - item.at < CHIME_SAME_ARRIVAL_MS),
									{ ...hint, at: now }
								].slice(-200);
							}
						}),
						auditTime(CHAT_LIVE_LIST_AUDIT_MS)
					);
					const writes$ = this.api.changed$.pipe(tap(() => (mine = true)));
					// A plain timer, not `live.ticks`: those stop while the tab is hidden.
					const ticks$ = timer(CHAT_BADGE_POLL_MS, CHAT_BADGE_POLL_MS);
					const others$ = merge(timer(0), ticks$, this.live.catchUp$).pipe(tap(() => (other = true)));
					const mode$ = this.live.mode$.pipe(
						tap((mode) => (live = mode === 'live')),
						ignoreElements()
					);
					return merge(others$, writes$, events$, mode$).pipe(
						// A read under way finishes; triggers meanwhile ask for one more after it.
						coalesceReads(() => {
							const mineAtStart = mine && !other;
							mine = other = false;
							// `other` again by the answer: something else came in while the read ran.
							return this.readStates().pipe(
								map((states) => ({ states, mineOnly: mineAtStart && !other && live }))
							);
						}),
						takeUntil(this.refused$),
						tap(({ states, mineOnly }) => {
							const found = mineOnly ? NO_ARRIVALS : arrivalsBetween(last, states);
							last = states;
							// Only while the flash is on: turning it back on then never lights the row for what came in meanwhile.
							if (found.any && this.preferences.flash()) this.arrivals.update((n) => n + 1);
							if (found.audible) this.sound.received(arrivalKeys(found.risen, created));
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
