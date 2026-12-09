import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { getPermissionsFromPlugins } from '@gauzy/plugin';
import { TaxPlugin } from './tax.plugin';
import { TAX_PERMISSIONS, TAX_PERMISSION_VALUES, taxPermission } from './tax.permissions';

/** The six values the plugin contributed before the tax engine, with the group each was listed under. */
const EXISTING: Array<[string, string]> = [
	['TAX_CATEGORIES_VIEW', 'GENERAL'],
	['TAX_CATEGORIES_EDIT', 'GENERAL'],
	['TAX_RATES_VIEW', 'GENERAL'],
	['TAX_RATES_EDIT', 'GENERAL'],
	['TAX_REGIMES_VIEW', 'GENERAL'],
	['TAX_REGIMES_EDIT', 'ADMINISTRATION']
];

const TAX_ENGINE_VALUES = [
	'TAX_SETTINGS_VIEW',
	'TAX_SETTINGS_EDIT',
	'TAX_ITEM_OVERRIDES_VIEW',
	'TAX_ITEM_OVERRIDES_EDIT',
	'TAX_ACCOUNTS_VIEW',
	'TAX_ACCOUNTS_EDIT',
	'TAX_DOCUMENT_OVERRIDE',
	'TAX_REGISTRATIONS_VIEW',
	'TAX_REGISTRATIONS_EDIT',
	'TAX_REPORTS_VIEW',
	'TAX_REPORTS_EDIT',
	'TAX_PERIODS_VIEW',
	'TAX_PERIODS_MANAGE',
	'WITHHOLDING_CATEGORIES_VIEW',
	'WITHHOLDING_CATEGORIES_EDIT',
	'WITHHOLDING_CERTIFICATES_EDIT',
	'WITHHOLDING_ENTRIES_VIEW',
	'WITHHOLDING_ENTRIES_ADJUST',
	'WITHHOLDING_REMIT'
];

const READ_VALUES = [
	'TAX_SETTINGS_VIEW',
	'TAX_ITEM_OVERRIDES_VIEW',
	'TAX_ACCOUNTS_VIEW',
	'TAX_REGISTRATIONS_VIEW',
	'TAX_REPORTS_VIEW',
	'TAX_PERIODS_VIEW',
	'WITHHOLDING_CATEGORIES_VIEW',
	'WITHHOLDING_ENTRIES_VIEW'
];

/** The keys that change what the organization files, pays or posts, so they can be given to a second person. */
const SECOND_PERSON_VALUES = [
	'TAX_DOCUMENT_OVERRIDE',
	'TAX_PERIODS_MANAGE',
	'WITHHOLDING_ENTRIES_ADJUST',
	'WITHHOLDING_REMIT'
];

/** The permission values a role of a new tenant is granted. */
function grantedTo(role: RolesEnum): string[] {
	const granted = TAX_PERMISSIONS.filter((contribution) => (contribution.defaultFor ?? []).includes(role));
	return granted.map((contribution) => contribution.value);
}

function contributionOf(value: string) {
	return TAX_PERMISSIONS.find((contribution) => contribution.value === value);
}

describe('tax permission catalogue', () => {
	it('contributes the six existing values unchanged, then the nineteen tax engine values, through the plugin', () => {
		const existing = TAX_PERMISSIONS.slice(0, EXISTING.length);

		expect(getPermissionsFromPlugins([TaxPlugin])).toEqual(TAX_PERMISSIONS);
		expect(existing.map((contribution) => [contribution.value, contribution.group])).toEqual(EXISTING);
		expect(existing.filter((contribution) => contribution.defaultFor !== undefined)).toEqual([]);
		expect(TAX_PERMISSIONS.slice(EXISTING.length).map((contribution) => contribution.value)).toEqual(
			TAX_ENGINE_VALUES
		);
		expect(Object.values(TAX_PERMISSION_VALUES)).toEqual(TAX_PERMISSIONS.map((contribution) => contribution.value));
	});

	it('gives every new value a label, a description and a catalogue group', () => {
		for (const value of TAX_ENGINE_VALUES) {
			const contribution = contributionOf(value);

			expect(contribution?.label.length).toBeGreaterThan(0);
			expect(contribution?.description?.length).toBeGreaterThan(0);
			expect(['GENERAL', 'ADMINISTRATION']).toContain(contribution?.group);
		}
	});

	it('lists the settings, the account map and the second-person keys under administration', () => {
		const administration = TAX_ENGINE_VALUES.filter((value) => contributionOf(value)?.group === 'ADMINISTRATION');

		expect(administration).toEqual([
			'TAX_SETTINGS_EDIT',
			'TAX_ACCOUNTS_EDIT',
			'TAX_DOCUMENT_OVERRIDE',
			'TAX_PERIODS_MANAGE',
			'WITHHOLDING_ENTRIES_ADJUST',
			'WITHHOLDING_REMIT'
		]);
		expect(SECOND_PERSON_VALUES.every((value) => administration.includes(value))).toBe(true);
	});

	it('never collides with a permission the platform already has', () => {
		const builtIn = new Set<string>(Object.values(PermissionsEnum));

		expect(TAX_ENGINE_VALUES.filter((value) => builtIn.has(value))).toEqual([]);
	});

	it('grants a new tenant every value for its administrators and the read values for its bookkeeping role', () => {
		expect(grantedTo(RolesEnum.SUPER_ADMIN)).toEqual(TAX_ENGINE_VALUES);
		expect(grantedTo(RolesEnum.ADMIN)).toEqual(TAX_ENGINE_VALUES);
		expect(grantedTo(RolesEnum.DATA_ENTRY)).toEqual(READ_VALUES);
		expect(grantedTo(RolesEnum.MANAGER)).toEqual([]);
		expect(grantedTo(RolesEnum.EMPLOYEE)).toEqual([]);
		expect(grantedTo(RolesEnum.VIEWER)).toEqual([]);
		expect(grantedTo(RolesEnum.CANDIDATE)).toEqual([]);
		expect(grantedTo(RolesEnum.INTERVIEWER)).toEqual([]);
	});

	it('types a new value as a platform permission without changing it', () => {
		expect(taxPermission(TAX_PERMISSION_VALUES.WITHHOLDING_REMIT)).toBe('WITHHOLDING_REMIT');
	});
});
