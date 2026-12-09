// The core barrel boots the whole application graph; the plugin reaches only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { PermissionsEnum } from '@gauzy/contracts';
import { getPermissionsFromPlugins } from '@gauzy/plugin';
import { BusinessDocumentsPlugin } from './business-documents.plugin';
import { BUSINESS_DOCUMENTS_PERMISSIONS, BusinessDocumentsPermissions } from './business-documents.permissions';

const OWN_KEYS = [
	'BUSINESS_DOCUMENTS_VIEW',
	'BUSINESS_DOCUMENTS_NUMBER_VOID',
	'BUSINESS_DOCUMENTS_NUMBER_OVERRIDE',
	'BUSINESS_DOCUMENTS_TOLERANCE_EDIT',
	'BUSINESS_DOCUMENTS_TOLERANCE_OVERRIDE',
	'BUSINESS_DOCUMENTS_LINE_CLOSE',
	'BUSINESS_DOCUMENTS_CHANGE_REQUEST',
	'BUSINESS_DOCUMENTS_CHANGE_APPROVE',
	'BUSINESS_DOCUMENTS_RECURRENCE_MANAGE',
	'BUSINESS_DOCUMENTS_BULK_RUN',
	'BUSINESS_DOCUMENTS_POLICY_EDIT'
];

/** The permission values a role is granted on a new tenant. */
function grantedTo(role: string): string[] {
	const granted = BUSINESS_DOCUMENTS_PERMISSIONS.filter((contribution) =>
		(contribution.defaultFor ?? []).includes(role)
	);
	return granted.map((contribution) => contribution.value);
}

describe('business documents permission catalogue', () => {
	it('contributes the eleven engine keys through the plugin, each with a label, a group and a description', () => {
		expect(getPermissionsFromPlugins([BusinessDocumentsPlugin])).toEqual(BUSINESS_DOCUMENTS_PERMISSIONS);
		expect(BUSINESS_DOCUMENTS_PERMISSIONS.map((contribution) => contribution.value)).toEqual(OWN_KEYS);

		for (const contribution of BUSINESS_DOCUMENTS_PERMISSIONS) {
			expect(contribution.label.length).toBeGreaterThan(0);
			expect(contribution.description?.length).toBeGreaterThan(0);
			expect(['GENERAL', 'ADMINISTRATION']).toContain(contribution.group);
		}
	});

	it('guards with exactly the keys it contributes, plus the platform numbering pair', () => {
		const guardValues = Object.values(BusinessDocumentsPermissions).map((value) => String(value));

		expect(guardValues).toEqual([...OWN_KEYS, PermissionsEnum.SEQUENCES_VIEW, PermissionsEnum.SEQUENCES_EDIT]);
	});

	it('never collides with a permission the platform already has', () => {
		const builtIn = new Set<string>(Object.values(PermissionsEnum));

		expect(OWN_KEYS.filter((value) => builtIn.has(value))).toEqual([]);
	});

	it('grants each role of a new tenant what the plan gives it, and nothing to the other roles', () => {
		expect(grantedTo('SUPER_ADMIN')).toEqual(OWN_KEYS);
		expect(grantedTo('ADMIN')).toEqual(OWN_KEYS);
		expect(grantedTo('MANAGER')).toEqual([
			'BUSINESS_DOCUMENTS_VIEW',
			'BUSINESS_DOCUMENTS_LINE_CLOSE',
			'BUSINESS_DOCUMENTS_CHANGE_REQUEST',
			'BUSINESS_DOCUMENTS_RECURRENCE_MANAGE',
			'BUSINESS_DOCUMENTS_BULK_RUN'
		]);
		expect(grantedTo('DATA_ENTRY')).toEqual(['BUSINESS_DOCUMENTS_VIEW', 'BUSINESS_DOCUMENTS_CHANGE_REQUEST']);
		expect(grantedTo('VIEWER')).toEqual(['BUSINESS_DOCUMENTS_VIEW']);
		expect(grantedTo('EMPLOYEE')).toEqual([]);
		expect(grantedTo('CANDIDATE')).toEqual([]);
		expect(grantedTo('INTERVIEWER')).toEqual([]);
	});
});
