import { PermissionsEnum } from '@gauzy/contracts';
import { PRICING_PERMISSION_VALUES, PRICING_PERMISSIONS } from './pricing.permissions';

const NEW_VALUES = ['PRICING_GUARD_OVERRIDE', 'PRICING_SETTINGS_EDIT', 'PRICING_INSIGHTS_VIEW'];

/** The new values a role is granted on a new tenant. */
function newValuesGrantedTo(role: string): string[] {
	return PRICING_PERMISSIONS.filter((contribution) => NEW_VALUES.includes(contribution.value))
		.filter((contribution) => (contribution.defaultFor ?? []).includes(role))
		.map((contribution) => contribution.value);
}

describe('the pricing permission contributions', () => {
	it('contributes the guard override, settings and insights values, each labelled and described', () => {
		const contributed = PRICING_PERMISSIONS.filter((contribution) => NEW_VALUES.includes(contribution.value));

		expect(contributed.map((contribution) => contribution.value)).toEqual(NEW_VALUES);
		for (const contribution of contributed) {
			expect(contribution.label.length).toBeGreaterThan(0);
			expect(contribution.description?.length).toBeGreaterThan(0);
		}
	});

	it('lists the settings value with the administrative ones and the other two as routine', () => {
		const groupOf = (value: string) =>
			PRICING_PERMISSIONS.find((contribution) => contribution.value === value)?.group;

		expect(groupOf('PRICING_SETTINGS_EDIT')).toBe('ADMINISTRATION');
		expect(groupOf('PRICING_GUARD_OVERRIDE')).toBe('GENERAL');
		expect(groupOf('PRICING_INSIGHTS_VIEW')).toBe('GENERAL');
	});

	it('grants the three values to the roles the plan names on a new tenant, and to no other role', () => {
		expect(newValuesGrantedTo('SUPER_ADMIN')).toEqual(NEW_VALUES);
		expect(newValuesGrantedTo('ADMIN')).toEqual(NEW_VALUES);
		expect(newValuesGrantedTo('MANAGER')).toEqual(['PRICING_INSIGHTS_VIEW']);
		for (const role of ['DATA_ENTRY', 'EMPLOYEE', 'CANDIDATE', 'VIEWER', 'INTERVIEWER']) {
			expect(newValuesGrantedTo(role)).toEqual([]);
		}
	});

	it('names each value once, beside the ones it contributed before, none of them a platform value', () => {
		const builtIn = new Set<string>(Object.values(PermissionsEnum));

		expect(NEW_VALUES.filter((value) => builtIn.has(value))).toEqual([]);
		expect(Object.values(PRICING_PERMISSION_VALUES)).toEqual(
			PRICING_PERMISSIONS.map((contribution) => contribution.value)
		);
	});
});
