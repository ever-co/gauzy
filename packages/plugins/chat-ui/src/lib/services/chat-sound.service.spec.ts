import { TestBed } from '@angular/core/testing';
import { CHAT_PREFERENCES_STORAGE_KEY, CHAT_TONES, ChatPreferencesService } from './chat-preferences.service';
import { CHIME_LAST_STORAGE_KEY, ChatSoundService } from './chat-sound.service';

describe('ChatSoundService', () => {
	const w = window as unknown as { AudioContext?: unknown };
	afterEach(() => {
		delete w.AudioContext;
		localStorage.removeItem(CHAT_PREFERENCES_STORAGE_KEY);
		localStorage.removeItem(CHIME_LAST_STORAGE_KEY);
		TestBed.resetTestingModule();
	});

	const create = () => TestBed.inject(ChatSoundService);

	/** A stand-in audio context that records the tones it is asked to play. */
	function fakeAudio(state: AudioContextState = 'running') {
		const param = () => ({ setValueAtTime: jest.fn(), exponentialRampToValueAtTime: jest.fn() });
		const played: { start: jest.Mock; stop: jest.Mock }[] = [];
		const resume = jest.fn(() => Promise.resolve());
		const created = jest.fn();
		class FakeContext {
			currentTime = 0;
			state = state;
			destination = {};
			resume = resume;
			constructor() {
				created();
			}
			createOscillator() {
				const tone = {
					type: '',
					frequency: param(),
					connect: (next: unknown) => next,
					start: jest.fn(),
					stop: jest.fn()
				};
				played.push(tone);
				return tone;
			}
			createGain() {
				return { gain: param(), connect: (next: unknown) => next };
			}
		}
		w.AudioContext = FakeContext;
		return { played, resume, created };
	}

	it('plays a two-note chime for a received message, opening the audio once', () => {
		const { played, created } = fakeAudio();
		const sound = create();
		sound.received();
		sound.received();
		expect(created).toHaveBeenCalledTimes(1);
		expect(played).toHaveLength(4);
		expect(played[0].start).toHaveBeenCalled();
		expect(played[0].stop).toHaveBeenCalled();
	});

	it('plays an arrival once per browser: a tab that reads the same one later stays silent, a new one plays at once', async () => {
		const { played } = fakeAudio();
		const n = navigator as unknown as { locks?: unknown };
		const requested: string[] = [];
		n.locks = {
			request: async (name: string, callback: () => void) => {
				requested.push(name);
				callback();
			}
		};
		try {
			const sound = create();
			sound.received(['m:a']); // this tab's read: plays
			sound.received(['m:a']); // another tab's read of the same arrival, later: silent
			sound.received(['m:b']); // the next message, a moment after: plays
			sound.received(['m:a', 'm:b']); // a slower tab that read both at once: silent
			sound.received(['m:b', 'm:c']); // one of them new: plays
			await Promise.resolve();
			expect(played).toHaveLength(6);
			expect(requested).toHaveLength(5);
		} finally {
			delete n.locks;
		}
	});

	it('leaves the chime to another tab while the browser will not let this one play yet', () => {
		const { played } = fakeAudio('suspended');
		Object.defineProperty(navigator, 'userActivation', { value: { hasBeenActive: false }, configurable: true });
		try {
			create().received(['m:a']);
			expect(played).toHaveLength(0);
			expect(localStorage.getItem(CHIME_LAST_STORAGE_KEY)).toBeNull();
		} finally {
			delete (navigator as unknown as { userActivation?: unknown }).userActivation;
		}
	});

	it('wakes an audio context the browser put to sleep', () => {
		const { resume } = fakeAudio('suspended');
		create().received();
		expect(resume).toHaveBeenCalled();
	});

	it('does nothing where the browser has no audio', () => {
		expect(() => create().received()).not.toThrow();
	});

	it('stays silent while the sound is turned off, but still plays the test sound', () => {
		const { played } = fakeAudio();
		const sound = create();
		TestBed.inject(ChatPreferencesService).set('sound', false);
		sound.received();
		expect(played).toHaveLength(0);

		sound.preview();
		expect(played).toHaveLength(2);

		TestBed.inject(ChatPreferencesService).set('sound', true);
		sound.received();
		expect(played).toHaveLength(4);
	});

	it('plays every sound, and the picked one for a new message', () => {
		const { played } = fakeAudio();
		const sound = create();
		for (const tone of CHAT_TONES) {
			const before = played.length;
			sound.preview(tone);
			expect(played.length).toBeGreaterThan(before);
		}

		// Pop is one note, the chime two.
		played.length = 0;
		TestBed.inject(ChatPreferencesService).setTone('pop');
		sound.received();
		expect(played).toHaveLength(1);
	});
});
