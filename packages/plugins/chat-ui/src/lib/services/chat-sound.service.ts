import { inject, Injectable } from '@angular/core';
import { ChatPreferencesService, DEFAULT_CHAT_TONE } from './chat-preferences.service';
import type { ChatTone } from './chat-preferences.service';

/** One note of a sound: when it starts (seconds after the sound does), its pitch, length, wave and loudness. */
interface Note {
	at: number;
	frequency: number;
	seconds: number;
	/** Where the pitch glides to by the note's end (a "pop" falls); it holds still when not given. */
	glideTo?: number;
	wave?: OscillatorType;
	/** Peak loudness, 0 to 1. */
	volume?: number;
}

/** How loud a note peaks unless it says otherwise: clear enough to notice, well under the page's own media. */
const VOLUME = 0.12;

/**
 * The notes of each sound. Each is synthesized here from plain tones (Web Audio): no recording, no audio file,
 * nothing taken from elsewhere, so there is no licence or copyright to clear. None copies a known product's
 * notification sound.
 */
const TONES: Record<ChatTone, Note[]> = {
	// Two soft notes, rising (G5, then D6 overlapping it a little).
	chime: [
		{ at: 0, frequency: 784, seconds: 0.14 },
		{ at: 0.1, frequency: 1175, seconds: 0.26 }
	],
	// One short drop in pitch.
	pop: [{ at: 0, frequency: 880, glideTo: 440, seconds: 0.09, volume: 0.16 }],
	// One clear note (C6) with a quiet overtone, ringing out.
	bell: [
		{ at: 0, frequency: 1047, seconds: 0.7 },
		{ at: 0, frequency: 2094, seconds: 0.35, volume: 0.03 }
	],
	// Three quick notes up a major chord (C6, E6, G6).
	ripple: [
		{ at: 0, frequency: 1047, seconds: 0.09, volume: 0.09 },
		{ at: 0.07, frequency: 1319, seconds: 0.09, volume: 0.09 },
		{ at: 0.14, frequency: 1568, seconds: 0.18, volume: 0.09 }
	],
	// Two short, warm, woody taps (a fifth apart).
	wood: [
		{ at: 0, frequency: 523, seconds: 0.12, wave: 'triangle', volume: 0.2 },
		{ at: 0.11, frequency: 784, seconds: 0.16, wave: 'triangle', volume: 0.2 }
	]
};

/** The Web Lock the open tabs of one browser take in turn to check and note the arrival they chime for. */
const CHIME_LOCK = 'gauzy-chat-chime';

/** Where the open tabs of one browser note the arrivals chimed lately: each one's key and when. */
export const CHIME_LAST_STORAGE_KEY = 'gauzy-chat-chime-last';

/**
 * How long a chimed arrival stays noted: past every tab's own read of it (a hidden tab's timers can wait a minute, and a
 * tab without live events reads each minute).
 */
export const CHIME_SAME_ARRIVAL_MS = 2 * 60_000;

/** The most arrivals noted at once. */
const CHIME_NOTED_MAX = 200;

/** The browser's audio context constructor, where it has one (the prefixed one in older Safari). */
function audioContextClass(): typeof AudioContext | null {
	if (typeof window === 'undefined') return null;
	const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
	return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/**
 * The chat's sounds, made in the browser (Web Audio). Where the browser has no audio, or will not play before the
 * person has clicked or typed on the page once (its autoplay rule), nothing plays and nothing breaks. The person turns
 * them off, and picks which one plays, in the chat page's settings.
 */
@Injectable({ providedIn: 'root' })
export class ChatSoundService {
	private readonly preferences = inject(ChatPreferencesService);
	private context: AudioContext | null = null;

	/**
	 * The chosen sound: something new came in for me. Nothing while the sounds are turned off. Every open tab reads the
	 * same arrivals, each at its own time and in its own batches, so the tabs of one browser note each arrival they
	 * chimed for (`arrivals`, one key each) and a read whose arrivals were all chimed already stays silent; a read with a
	 * new one plays, however soon. A tab the browser will not let play yet (no click or key press on it) leaves the
	 * chime to the others.
	 */
	received(arrivals: readonly string[] = []): void {
		if (!this.preferences.sound() || !this.mayPlay()) return;
		const locks =
			typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
		if (!locks?.request) {
			this.chimeOnce(arrivals);
			return;
		}
		// The tabs check and note the arrivals one at a time; where the lock fails, the tab goes on as one without locks.
		void locks.request(CHIME_LOCK, () => this.chimeOnce(arrivals)).catch(() => this.chimeOnce(arrivals));
	}

	/** A sound on demand (the settings' test, or a sound just picked), whether the sounds are on or off. */
	preview(tone: ChatTone = this.preferences.tone()): void {
		this.play(tone);
	}

	/** Plays the chosen sound, unless a tab of this browser already played it for every one of the arrivals. */
	private chimeOnce(arrivals: readonly string[]): void {
		if (arrivals.length && this.allChimed(arrivals)) return;
		this.play(this.preferences.tone());
	}

	/** Whether every arrival was chimed lately (in any tab); notes them all as chimed now when not. */
	private allChimed(arrivals: readonly string[]): boolean {
		try {
			const now = Date.now();
			const stored = JSON.parse(localStorage.getItem(CHIME_LAST_STORAGE_KEY) ?? '[]') as unknown;
			const noted = new Map<string, number>();
			for (const entry of Array.isArray(stored) ? stored : []) {
				const [key, at] = Array.isArray(entry) ? entry : [];
				if (typeof key === 'string' && now - Number(at) < CHIME_SAME_ARRIVAL_MS) noted.set(key, Number(at));
			}
			if (arrivals.every((key) => noted.has(key))) return true;
			for (const key of arrivals) noted.set(key, now);
			localStorage.setItem(CHIME_LAST_STORAGE_KEY, JSON.stringify([...noted].slice(-CHIME_NOTED_MAX)));
		} catch {
			// No storage to share: this tab plays, as each tab did before.
		}
		return false;
	}

	/**
	 * Whether this tab may play a sound: its audio already runs, or the person clicked or typed on it once (the browser's
	 * autoplay rule). Browsers that do not say are taken to allow it.
	 */
	private mayPlay(): boolean {
		if (this.context?.state === 'running') return true;
		const activation =
			typeof navigator !== 'undefined'
				? (navigator as Navigator & { userActivation?: { hasBeenActive?: boolean } }).userActivation
				: undefined;
		return activation?.hasBeenActive ?? true;
	}

	private play(tone: ChatTone): void {
		const context = this.open();
		if (!context) return;
		try {
			const start = context.currentTime;
			for (const note of TONES[tone] ?? TONES[DEFAULT_CHAT_TONE]) this.note(context, start, note);
		} catch {
			// A sound is a nicety: a browser that refuses it changes nothing else.
		}
	}

	/** One note: a quick rise and a smooth fall, so it never clicks at either end. */
	private note(context: AudioContext, soundStart: number, note: Note): void {
		const start = soundStart + note.at;
		const end = start + note.seconds;
		const tone = context.createOscillator();
		tone.type = note.wave ?? 'sine';
		tone.frequency.setValueAtTime(note.frequency, start);
		if (note.glideTo) tone.frequency.exponentialRampToValueAtTime(note.glideTo, end);

		const volume = context.createGain();
		volume.gain.setValueAtTime(0.0001, start);
		volume.gain.exponentialRampToValueAtTime(note.volume ?? VOLUME, start + 0.012);
		volume.gain.exponentialRampToValueAtTime(0.0001, end);

		tone.connect(volume).connect(context.destination);
		tone.start(start);
		tone.stop(end + 0.02);
	}

	/** The audio context, opened once and woken if the browser put it to sleep; null where there is no audio. */
	private open(): AudioContext | null {
		try {
			if (!this.context) {
				const Context = audioContextClass();
				if (!Context) return null;
				this.context = new Context();
			}
			if (this.context.state === 'suspended') void this.context.resume().catch(() => undefined);
			return this.context;
		} catch {
			return null;
		}
	}
}
