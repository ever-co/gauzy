jest.mock('@gauzy/ui-core/core', () => jest.requireActual('../testing/ui-core-stubs').coreStubs());

import { TestBed } from '@angular/core/testing';
import { Store } from '@gauzy/ui-core/core';
import { SCOPE, storeWith } from '../testing/catalog-fixtures';
import { CatalogContextService } from './catalog-context.service';

describe('Whose catalog is shown', () => {
	it('is the same one while the profile of the person changes, and another with another organization', () => {
		const store = storeWith();
		TestBed.configureTestingModule({ providers: [{ provide: Store, useValue: store }] });
		const { scope } = TestBed.inject(CatalogContextService);
		const first = scope();
		expect(first).toEqual(SCOPE);
		store.user$.next({ ...store.user$.value });
		expect(scope()).toBe(first);
		store.selectedOrganization$.next({ id: 'org-2' });
		expect(scope()).toEqual({ ...SCOPE, organizationId: 'org-2' });
		store.selectedOrganization$.next(null);
		expect(scope()).toBeNull();
	});
});
