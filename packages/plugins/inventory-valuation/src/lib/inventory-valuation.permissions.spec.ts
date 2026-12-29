// The core barrel boots the whole application graph; the plugin takes decorators, base classes and helpers from it.
jest.mock('@gauzy/core', () => jest.requireActual('./testing/core-stand-in').coreStandIn());

import 'reflect-metadata';
import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { getPermissionsFromPlugins } from '@gauzy/plugin';
import { INVENTORY_VALUATION_PERMISSIONS, InventoryValuationPermissions } from './inventory-valuation.permissions';
import { InventoryValuationPlugin } from './inventory-valuation.plugin';

const OWN_KEYS = [
	'STOCK_VALUATION_VIEW',
	'STOCK_VALUATION_EDIT',
	'LANDED_COST_EDIT',
	'LANDED_COST_CONFIRM',
	'STOCK_CLOSING_MANAGE',
	'STOCK_FREEZE_OVERRIDE',
	'STOCK_INTEGRITY_MANAGE'
];

/** The permission values a role is granted on a new tenant. */
function grantedTo(role: string): string[] {
	const granted = INVENTORY_VALUATION_PERMISSIONS.filter((contribution) => contribution.defaultFor?.includes(role));
	return granted.map((contribution) => contribution.value);
}

describe('the stock valuation permissions', () => {
	it('are contributed through the plugin, each with a label, a group and a description', () => {
		expect(getPermissionsFromPlugins([InventoryValuationPlugin])).toEqual(INVENTORY_VALUATION_PERMISSIONS);
		expect(INVENTORY_VALUATION_PERMISSIONS.map((contribution) => contribution.value)).toEqual(OWN_KEYS);
		for (const contribution of INVENTORY_VALUATION_PERMISSIONS) {
			expect(contribution.label).toMatch(/\S/);
			expect(contribution.description).toMatch(/\S/);
			expect(['GENERAL', 'ADMINISTRATION']).toContain(contribution.group);
		}
	});

	it('are the keys the routes will be guarded with, and none the platform already has', () => {
		expect(Object.values(InventoryValuationPermissions)).toEqual(OWN_KEYS);
		const platform = new Set<string>(Object.values(PermissionsEnum));
		expect(OWN_KEYS.filter((key) => platform.has(key))).toEqual([]);
	});

	it('go to administrators in full, to managers for looking and drafting, and to no other role', () => {
		const granted = Object.fromEntries(Object.values(RolesEnum).map((role) => [role, grantedTo(role)]));
		const others = Object.keys(granted).filter(
			(role) => ![RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN, RolesEnum.MANAGER].includes(role as RolesEnum)
		);

		expect(granted[RolesEnum.SUPER_ADMIN]).toEqual(OWN_KEYS);
		expect(granted[RolesEnum.ADMIN]).toEqual(OWN_KEYS);
		expect(granted[RolesEnum.MANAGER]).toEqual(['STOCK_VALUATION_VIEW', 'LANDED_COST_EDIT']);
		expect(others).not.toEqual([]);
		expect(others.filter((role) => granted[role].length > 0)).toEqual([]);
	});
});
