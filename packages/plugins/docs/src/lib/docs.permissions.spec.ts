/**
 * The drive permissions, read the way the platform reads them for a new tenant: from a configured plugin list. The
 * plugin class itself is not loaded here (its entities need the whole kernel); a class that declares the same
 * contributions stands for it, and `docs.plugin.spec.ts` checks that the plugin declares them.
 */
jest.mock('@gauzy/config', () => {
	const actual = jest.requireActual('@gauzy/config');
	const { GauzyCorePlugin } = jest.requireActual('@gauzy/plugin');
	const { DOCS_PERMISSION_CONTRIBUTIONS: permissions } = jest.requireActual('./docs.permissions');
	class DeclaresDrivePermissions {}
	GauzyCorePlugin({ permissions })(DeclaresDrivePermissions);
	return { ...actual, getConfig: () => ({ ...actual.getConfig(), plugins: [DeclaresDrivePermissions] }) };
});

import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { getProvisionedGrants } from '@gauzy/core/src/lib/role-permission/provisioned-role-grants';
import { DOCS_PERMISSION_CONTRIBUTIONS, DrivePermissions } from './docs.permissions';

const KEYS = ['DRIVE_LINK_CREATE', 'DRIVE_SETTINGS_MANAGE', 'DRIVE_RETENTION_MANAGE', 'DRIVE_WEBDAV_USE'];

describe('drive permissions', () => {
	it('are the four of the drive, each labelled, described and in its group', () => {
		expect(Object.values(DrivePermissions).map(String)).toEqual(KEYS);
		expect(DOCS_PERMISSION_CONTRIBUTIONS.map(({ value, group }) => ({ value, group }))).toEqual([
			{ value: 'DRIVE_LINK_CREATE', group: 'ADMINISTRATION' },
			{ value: 'DRIVE_SETTINGS_MANAGE', group: 'ADMINISTRATION' },
			{ value: 'DRIVE_RETENTION_MANAGE', group: 'ADMINISTRATION' },
			{ value: 'DRIVE_WEBDAV_USE', group: 'GENERAL' }
		]);
		for (const { label, description } of DOCS_PERMISSION_CONTRIBUTIONS) {
			expect(label.length).toBeGreaterThan(0);
			expect(description.length).toBeGreaterThan(0);
		}
	});

	it('take no value the platform already has', () => {
		const builtIn = new Set<string>(Object.values(PermissionsEnum));

		expect(KEYS.filter((key) => builtIn.has(key))).toEqual([]);
	});

	it.each([
		[RolesEnum.SUPER_ADMIN, KEYS],
		[RolesEnum.ADMIN, KEYS],
		[RolesEnum.MANAGER, ['DRIVE_LINK_CREATE', 'DRIVE_WEBDAV_USE']],
		[RolesEnum.EMPLOYEE, ['DRIVE_WEBDAV_USE']],
		[RolesEnum.VIEWER, []],
		[RolesEnum.DATA_ENTRY, []],
		[RolesEnum.CANDIDATE, []],
		[RolesEnum.INTERVIEWER, []]
	])('give the %s of a new tenant what the role is meant to have', (role, expected) => {
		const granted = getProvisionedGrants(role);

		expect(KEYS.filter((key) => granted.has(key))).toEqual(expected);
	});
});
