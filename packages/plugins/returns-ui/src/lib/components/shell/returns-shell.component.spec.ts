import { PermissionsEnum } from '@gauzy/contracts';
import { renderPage, storeWith, textOf } from '../../testing/returns-fixtures';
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
});
