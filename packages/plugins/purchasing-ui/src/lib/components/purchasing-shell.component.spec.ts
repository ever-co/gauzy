jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));

import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Store } from '@gauzy/ui-core/core';
import { storeOf } from '../../testing/fixtures';
import { PurchasingShellComponent } from './purchasing-shell.component';

describe('PurchasingShellComponent', () => {
	function render(options: Parameters<typeof storeOf>[1]) {
		const store = storeOf([], options);
		TestBed.configureTestingModule({
			imports: [PurchasingShellComponent],
			providers: [{ provide: Store, useValue: store }]
		});
		const leave = jest.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
		const fixture = TestBed.createComponent(PurchasingShellComponent);
		const settle = () => {
			tick();
			fixture.detectChanges();
		};
		settle();
		return { store, leave, settle, outlet: () => fixture.nativeElement.querySelector('router-outlet') };
	}

	it('shows the pages while the feature is on', fakeAsync(() => {
		const { outlet, leave } = render({ enabled: true });
		expect(outlet()).not.toBeNull();
		expect(leave).not.toHaveBeenCalled();
	}));

	it('shows nothing until an organization is selected, then goes to the dashboard when it has the feature off', fakeAsync(() => {
		const { store, outlet, leave, settle } = render({ enabled: false, organization: false });
		expect(outlet()).toBeNull();
		expect(leave).not.toHaveBeenCalled();

		store.selectedOrganization$.next({ id: 'org-1' });
		settle();
		expect(outlet()).toBeNull();
		expect(leave).toHaveBeenCalledWith('/pages/dashboard');
	}));

	it('waits for the switches of a newly selected organization before it decides', fakeAsync(() => {
		const { store, outlet, leave, settle } = render({ enabled: false, organization: false });
		store.selectedOrganization$.next({ id: 'org-1' });
		store.state.enabled = true;
		store.featureOrganizations$.next([{}]);
		settle();
		expect(outlet()).not.toBeNull();
		expect(leave).not.toHaveBeenCalled();
	}));

	it('waits for the switches after signing in, when the organization is selected before they are read', fakeAsync(() => {
		const { store, outlet, leave, settle } = render({ enabled: false, switches: false });
		tick(500);
		expect(outlet()).toBeNull();
		expect(leave).not.toHaveBeenCalled();
		store.state.enabled = true;
		store.featureTenant$.next([{}]);
		settle();
		expect(outlet()).not.toBeNull();
		expect(leave).not.toHaveBeenCalled();
	}));

	it('goes to the dashboard when the switches never arrive', fakeAsync(() => {
		const { leave } = render({ enabled: false, switches: false });
		tick(10_000);
		expect(leave).toHaveBeenCalledWith('/pages/dashboard');
	}));

	it('closes the pages when another organization without the feature is selected', fakeAsync(() => {
		const { store, outlet, leave, settle } = render({ enabled: true });
		store.state.enabled = false;
		store.selectedOrganization$.next({ id: 'org-2' });
		settle();
		expect(outlet()).toBeNull();
		expect(leave).toHaveBeenCalledWith('/pages/dashboard');
	}));
});
