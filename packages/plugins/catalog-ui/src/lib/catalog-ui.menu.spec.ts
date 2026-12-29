import { Injector } from '@angular/core';
import { PermissionsEnum } from '@gauzy/contracts';
import { BaseNavMenuComponent, NavMenuBuilderService, NavMenuSectionItem, Store } from '@gauzy/ui-core/core';
import { registerCatalogNavItem } from './catalog-ui.plugin';

/** The entry the plugin adds, put through the app menu's own rule for what it shows. */
describe('The Catalog entry of the menu', () => {
	function entryFor(permissions: string[], features: string[]) {
		const store = {
			hasAnyPermission: (...asked: PermissionsEnum[]) => asked.some((one) => permissions.includes(one)),
			hasFeatureEnabled: (feature: string) => features.includes(feature)
		};
		const addNavMenuItems = jest.fn();
		const injector = Injector.create({
			providers: [
				{ provide: Store, useValue: store },
				{ provide: NavMenuBuilderService, useValue: { addNavMenuItems } }
			]
		});
		registerCatalogNavItem(injector);
		const [[entry], section, before] = addNavMenuItems.mock.calls[0] as [[NavMenuSectionItem], string, string];
		const isHidden = BaseNavMenuComponent.prototype.isSectionHidden.call(
			{ _store: store } as unknown as BaseNavMenuComponent,
			entry
		);
		return { entry, section, before, isHidden };
	}

	const BOTH = ['FEATURE_CATALOG', 'FEATURE_ITEM_MASTER'];

	it('stands right after Inventory and leads to the catalog', () => {
		const { entry, section, before } = entryFor(['PRODUCTS_VIEW'], BOTH);
		expect(section).toBe('organization');
		expect(before).toBe('organization-tags');
		expect(entry).toMatchObject({ link: '/pages/catalog', data: { translationKey: 'CATALOG.MENU' } });
	});

	it('is shown with both features on and the permission to view products', () => {
		expect(entryFor(['PRODUCTS_VIEW'], BOTH).isHidden).toBe(false);
	});

	it.each([
		['both features off', []],
		['only the catalog on', ['FEATURE_CATALOG']],
		['only the item master on', ['FEATURE_ITEM_MASTER']]
	])('is hidden with %s', (_state, features) => {
		expect(entryFor(['PRODUCTS_VIEW'], features).isHidden).toBe(true);
	});

	it('is hidden without the permission to view products', () => {
		expect(entryFor(['ALL_ORG_VIEW', 'ORG_INVENTORY_VIEW'], BOTH).isHidden).toBe(true);
	});
});
