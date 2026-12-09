import { createEnvironmentInjector, EnvironmentInjector, runInInjectionContext } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { dismissOnEscape } from './dialog-escape';

describe('dismissOnEscape', () => {
	let injector: EnvironmentInjector;
	let dismiss: jest.Mock;

	const key = (type: 'keydown' | 'keyup', init: KeyboardEventInit = {}) =>
		document.body.dispatchEvent(new KeyboardEvent(type, { key: 'Escape', bubbles: true, ...init }));
	const openPopup = (tag: string) => document.body.appendChild(document.createElement(tag));

	beforeEach(() => {
		dismiss = jest.fn();
		injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
		runInInjectionContext(injector, () => dismissOnEscape(dismiss));
	});

	afterEach(() => {
		injector.destroy();
		document.body.innerHTML = '';
	});

	it('dismisses on Escape, and on no other key', () => {
		key('keydown', { key: 'Enter' });
		key('keyup', { key: 'Enter' });
		expect(dismiss).not.toHaveBeenCalled();

		key('keydown');
		key('keyup');
		expect(dismiss).toHaveBeenCalledTimes(1);
	});

	it.each(['nb-option-list', 'ng-dropdown-panel'])('leaves the press that closes a popup (%s) to it', (tag) => {
		const popup = openPopup(tag);
		// As the selects do: the popup is gone before the key comes up.
		const close = () => popup.remove();
		document.body.addEventListener('keydown', close, { once: true });

		key('keydown');
		expect(document.querySelector(tag)).toBeNull();
		key('keyup');
		expect(dismiss).not.toHaveBeenCalled();

		key('keydown');
		key('keyup');
		expect(dismiss).toHaveBeenCalledTimes(1);
	});

	it('leaves it to the popup while the key is held down', () => {
		const popup = openPopup('nb-option-list');
		key('keydown');
		popup.remove();
		key('keydown', { repeat: true });
		key('keyup');
		expect(dismiss).not.toHaveBeenCalled();
	});

	it('ignores a key that went down elsewhere', () => {
		key('keyup');
		expect(dismiss).not.toHaveBeenCalled();
	});

	it('stops with the dialog', () => {
		injector.destroy();
		key('keydown');
		key('keyup');
		expect(dismiss).not.toHaveBeenCalled();
		injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
	});
});
