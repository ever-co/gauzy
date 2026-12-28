import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { PermissionsEnum } from '@gauzy/contracts';
import { renderPage, storeWith, textOf, VIEW_PERMISSIONS } from '../../testing/returns-fixtures';
import { ReturnsShellComponent } from './returns-shell.component';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

describe('ReturnsShellComponent', () => {
	const sectionsFor = (...permissions: PermissionsEnum[]) => {
		const { el } = renderPage(ReturnsShellComponent, { api: {}, store: storeWith(permissions) });
		return Array.from(el.querySelectorAll('[data-test="sections"] a'), textOf);
	};

	it('names the pages the person may open', () => {
		expect(
			sectionsFor(PermissionsEnum.RETURNS_VIEW, PermissionsEnum.CLAIMS_VIEW, PermissionsEnum.EXCHANGES_VIEW)
		).toEqual(['Returns', 'Claims', 'Exchanges', 'Return reasons']);
	});

	it('leaves out the ones they may not', () => {
		expect(sectionsFor(PermissionsEnum.RETURNS_VIEW)).toEqual(['Returns', 'Return reasons']);
	});

	it('shows no menu where there is only one page', () => {
		expect(sectionsFor(PermissionsEnum.CLAIMS_VIEW)).toEqual([]);
	});

	it.each([
		['/pages/sales/returns', 'Returns'],
		['/pages/sales/returns/return-1', 'Returns'],
		['/pages/sales/returns/claims', 'Claims'],
		['/pages/sales/returns/claims/claim-1?from=mail', 'Claims'],
		['/pages/sales/returns/reasons', 'Return reasons']
	])('marks the page an address is on: %s', async (url, title) => {
		const { el, fixture } = renderPage(ReturnsShellComponent, { api: {}, store: storeWith(VIEW_PERMISSIONS) });
		const router = TestBed.inject(Router);
		router.resetConfig([{ path: '**', children: [] }]);
		await router.navigateByUrl(url);
		fixture.detectChanges();
		const marked = Array.from(el.querySelectorAll('[data-test="sections"] a[aria-current="page"]'), textOf);
		expect(marked).toEqual([title]);
	});
});
