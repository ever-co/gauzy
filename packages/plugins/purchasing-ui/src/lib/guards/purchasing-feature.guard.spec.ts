jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));

import { TestBed } from '@angular/core/testing';
import { UrlTree } from '@angular/router';
import { Store } from '@gauzy/ui-core/core';
import { storeOf } from '../../testing/fixtures';
import { purchasingFeatureGuard } from './purchasing-feature.guard';

describe('purchasingFeatureGuard', () => {
	function answer(options: Parameters<typeof storeOf>[1]) {
		TestBed.configureTestingModule({ providers: [{ provide: Store, useValue: storeOf([], options) }] });
		return TestBed.runInInjectionContext(() => purchasingFeatureGuard({} as never, {} as never));
	}

	it('opens the pages while the feature is on', () => {
		expect(answer({ enabled: true })).toBe(true);
	});

	it('sends the user to the dashboard while the feature is off', () => {
		const target = answer({ enabled: false });
		expect(target).toBeInstanceOf(UrlTree);
		expect(String(target)).toBe('/pages/dashboard');
	});

	it('leaves the answer to the page while no organization is selected yet', () => {
		expect(answer({ enabled: false, organization: false })).toBe(true);
	});

	it('leaves the answer to the page while the switches are not read yet, as right after signing in', () => {
		expect(answer({ enabled: false, switches: false })).toBe(true);
	});
});
