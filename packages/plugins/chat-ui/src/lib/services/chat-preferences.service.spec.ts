import { TestBed } from '@angular/core/testing';
import { CHAT_PREFERENCES_STORAGE_KEY, ChatPreferencesService, readPreferences } from './chat-preferences.service';

describe('ChatPreferencesService', () => {
	afterEach(() => {
		localStorage.removeItem(CHAT_PREFERENCES_STORAGE_KEY);
		TestBed.resetTestingModule();
	});

	it('has every preference on by default, and where what was kept cannot be read', () => {
		expect(readPreferences()).toEqual({ sound: true, flash: true, counts: true, tone: 'chime' });
		localStorage.setItem(CHAT_PREFERENCES_STORAGE_KEY, 'not json');
		expect(readPreferences()).toEqual({ sound: true, flash: true, counts: true, tone: 'chime' });
	});

	it('keeps only what is turned off in this browser, and nothing once all are on again', () => {
		const preferences = TestBed.inject(ChatPreferencesService);
		preferences.set('sound', false);
		preferences.set('counts', false);
		expect(preferences.sound()).toBe(false);
		expect(preferences.flash()).toBe(true);
		expect(JSON.parse(localStorage.getItem(CHAT_PREFERENCES_STORAGE_KEY) ?? '{}')).toEqual({ sound: false, counts: false });

		preferences.set('sound', true);
		preferences.set('counts', true);
		expect(localStorage.getItem(CHAT_PREFERENCES_STORAGE_KEY)).toBeNull();
	});

	it('starts from what this browser kept, and follows another tab changing it', () => {
		localStorage.setItem(CHAT_PREFERENCES_STORAGE_KEY, JSON.stringify({ flash: false }));
		const preferences = TestBed.inject(ChatPreferencesService);
		expect(preferences.flash()).toBe(false);

		localStorage.setItem(CHAT_PREFERENCES_STORAGE_KEY, JSON.stringify({ sound: false }));
		window.dispatchEvent(new StorageEvent('storage', { key: CHAT_PREFERENCES_STORAGE_KEY }));
		expect(preferences.flash()).toBe(true);
		expect(preferences.sound()).toBe(false);
	});

	it('keeps the picked sound, and ignores one it does not know', () => {
		const preferences = TestBed.inject(ChatPreferencesService);
		preferences.setTone('bell');
		expect(preferences.tone()).toBe('bell');
		expect(JSON.parse(localStorage.getItem(CHAT_PREFERENCES_STORAGE_KEY) ?? '{}')).toEqual({ tone: 'bell' });

		preferences.setTone('siren' as never);
		expect(preferences.tone()).toBe('bell');

		localStorage.setItem(CHAT_PREFERENCES_STORAGE_KEY, JSON.stringify({ tone: 'siren' }));
		expect(readPreferences().tone).toBe('chime');

		preferences.setTone('chime');
		expect(localStorage.getItem(CHAT_PREFERENCES_STORAGE_KEY)).toBeNull();
	});
});
