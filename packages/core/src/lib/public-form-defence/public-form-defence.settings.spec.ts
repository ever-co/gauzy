import {
	ExistingPublicForm,
	isPublicFormDefenceSwitchedOn,
	PUBLIC_FORM_DEFENCE_SETTINGS,
	publicFormDefenceSettingKey
} from './public-form-defence.settings';

describe('public form defence settings', () => {
	it('declares one switch per existing public form, each off by default', () => {
		const keys = PUBLIC_FORM_DEFENCE_SETTINGS.map((setting) => setting.key);

		expect(keys).toEqual([
			'publicFormDefence.appointmentBooking',
			'publicFormDefence.teamJoinRequest',
			'publicFormDefence.signUp',
			'publicFormDefence.publicInvoice'
		]);

		for (const setting of PUBLIC_FORM_DEFENCE_SETTINGS) {
			expect(setting).toMatchObject({ type: 'boolean', default: false });
		}
	});

	it('reads the organization of every form but sign-up, which happens before an organization exists', () => {
		const scopeOf = (form: ExistingPublicForm) =>
			PUBLIC_FORM_DEFENCE_SETTINGS.find((setting) => setting.key === publicFormDefenceSettingKey(form))?.scope;

		expect(scopeOf(ExistingPublicForm.APPOINTMENT_BOOKING)).toBe('ORGANIZATION');
		expect(scopeOf(ExistingPublicForm.TEAM_JOIN_REQUEST)).toBe('ORGANIZATION');
		expect(scopeOf(ExistingPublicForm.PUBLIC_INVOICE)).toBe('ORGANIZATION');
		expect(scopeOf(ExistingPublicForm.SIGN_UP)).toBe('TENANT');
	});

	it('leaves an existing form as it is today unless its switch is exactly on', () => {
		for (const value of [undefined, null, false, 'false', '', 0, 1, 'yes', {}]) {
			expect(isPublicFormDefenceSwitchedOn(value)).toBe(false);
		}

		expect(isPublicFormDefenceSwitchedOn(true)).toBe(true);
		expect(isPublicFormDefenceSwitchedOn('true')).toBe(true);
	});
});
