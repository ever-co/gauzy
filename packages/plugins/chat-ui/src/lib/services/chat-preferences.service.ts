import { DestroyRef, inject, Injectable, signal } from '@angular/core';
import type { Signal, WritableSignal } from '@angular/core';

/** Where this browser keeps the chat's preferences: only what differs from the defaults is written. */
export const CHAT_PREFERENCES_STORAGE_KEY = 'gauzy-chat-preferences';

/** The sounds a new message can make (their notes are in ChatSoundService). */
export const CHAT_TONES = ['chime', 'pop', 'bell', 'ripple', 'wood'] as const;
export type ChatTone = (typeof CHAT_TONES)[number];
export const DEFAULT_CHAT_TONE: ChatTone = 'chime';

export function isChatTone(value: unknown): value is ChatTone {
	return typeof value === 'string' && (CHAT_TONES as readonly string[]).includes(value);
}

/** The person's own choices about how the chat tells them about new messages; every switch is on by default. */
export interface ChatPreferences {
	/** A sound when a new message comes in. */
	sound: boolean;
	/** The sidebar's Chat row lights up for a moment when a new message comes in. */
	flash: boolean;
	/** The red unread counts on the sidebar's Chat entry and the top bar's chat icon. */
	counts: boolean;
	/** Which sound plays. */
	tone: ChatTone;
}

/** The on/off preferences. */
export type ChatPreference = 'sound' | 'flash' | 'counts';
const SWITCHES: readonly ChatPreference[] = ['sound', 'flash', 'counts'];

const DEFAULTS: ChatPreferences = { sound: true, flash: true, counts: true, tone: DEFAULT_CHAT_TONE };

/** The preferences as this browser last kept them; the defaults for what it cannot tell. */
export function readPreferences(): ChatPreferences {
	try {
		const kept = JSON.parse(localStorage.getItem(CHAT_PREFERENCES_STORAGE_KEY) ?? '{}') as Partial<Record<keyof ChatPreferences, unknown>>;
		return {
			sound: kept.sound !== false,
			flash: kept.flash !== false,
			counts: kept.counts !== false,
			tone: isChatTone(kept.tone) ? kept.tone : DEFAULT_CHAT_TONE
		};
	} catch {
		return { ...DEFAULTS };
	}
}

/**
 * The person's chat preferences (the settings dropdown of the chat page), kept in this browser: they hold across
 * reloads, and another open tab of the same browser follows a change at once. Nothing is sent to the server.
 */
@Injectable({ providedIn: 'root' })
export class ChatPreferencesService {
	private readonly switches: Record<ChatPreference, WritableSignal<boolean>>;
	private readonly toneValue: WritableSignal<ChatTone>;

	readonly sound: Signal<boolean>;
	readonly flash: Signal<boolean>;
	readonly counts: Signal<boolean>;
	readonly tone: Signal<ChatTone>;

	constructor() {
		const kept = readPreferences();
		this.switches = { sound: signal(kept.sound), flash: signal(kept.flash), counts: signal(kept.counts) };
		this.toneValue = signal(kept.tone);
		this.sound = this.switches.sound.asReadonly();
		this.flash = this.switches.flash.asReadonly();
		this.counts = this.switches.counts.asReadonly();
		this.tone = this.toneValue.asReadonly();

		// Another tab of this browser changed them.
		if (typeof window !== 'undefined') {
			const onStorage = (event: StorageEvent) => {
				if (event.key === CHAT_PREFERENCES_STORAGE_KEY || event.key === null) this.apply(readPreferences());
			};
			window.addEventListener('storage', onStorage);
			inject(DestroyRef).onDestroy(() => window.removeEventListener('storage', onStorage));
		}
	}

	/** Turns one preference on or off, and keeps the choice in this browser. */
	set(preference: ChatPreference, on: boolean): void {
		this.switches[preference].set(on);
		this.keep();
	}

	/** Picks the sound a new message makes, and keeps the choice in this browser. */
	setTone(tone: ChatTone): void {
		if (!isChatTone(tone)) return;
		this.toneValue.set(tone);
		this.keep();
	}

	/** Writes what differs from the defaults, or nothing once all is back to them. */
	private keep(): void {
		const changed: Partial<ChatPreferences> = {};
		for (const key of SWITCHES) if (!this.switches[key]()) changed[key] = false;
		if (this.toneValue() !== DEFAULT_CHAT_TONE) changed.tone = this.toneValue();
		try {
			if (Object.keys(changed).length) localStorage.setItem(CHAT_PREFERENCES_STORAGE_KEY, JSON.stringify(changed));
			else localStorage.removeItem(CHAT_PREFERENCES_STORAGE_KEY);
		} catch {
			// Storage refused (a private window): the choice holds for this page only.
		}
	}

	private apply(preferences: ChatPreferences): void {
		for (const key of SWITCHES) this.switches[key].set(preferences[key]);
		this.toneValue.set(preferences.tone);
	}
}
