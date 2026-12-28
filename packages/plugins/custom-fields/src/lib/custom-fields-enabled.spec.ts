import { isCustomFieldsEnabled } from './custom-fields-enabled';

describe('isCustomFieldsEnabled', () => {
	it('is on only for exactly "true"', () => {
		expect(isCustomFieldsEnabled({ GAUZY_CUSTOM_FIELDS_ENABLED: 'true' })).toBe(true);
		expect(isCustomFieldsEnabled({ GAUZY_CUSTOM_FIELDS_ENABLED: 'false' })).toBe(false);
		expect(isCustomFieldsEnabled({ GAUZY_CUSTOM_FIELDS_ENABLED: '' })).toBe(false);
		expect(isCustomFieldsEnabled({ GAUZY_CUSTOM_FIELDS_ENABLED: ' true' })).toBe(false);
		expect(isCustomFieldsEnabled({})).toBe(false);
	});

	it('stays off silently when unset, empty or false', () => {
		const warn = jest.fn();

		isCustomFieldsEnabled({}, warn);
		isCustomFieldsEnabled({ GAUZY_CUSTOM_FIELDS_ENABLED: '' }, warn);
		isCustomFieldsEnabled({ GAUZY_CUSTOM_FIELDS_ENABLED: 'false' }, warn);

		expect(warn).not.toHaveBeenCalled();
	});

	it('reports any other value once, without repeating it', () => {
		const warn = jest.fn();

		expect(isCustomFieldsEnabled({ GAUZY_CUSTOM_FIELDS_ENABLED: 'TRUE' }, warn)).toBe(false);
		expect(isCustomFieldsEnabled({ GAUZY_CUSTOM_FIELDS_ENABLED: 'yes' }, warn)).toBe(false);
		expect(warn).toHaveBeenCalledTimes(2);
		expect(String(warn.mock.calls[0][0])).not.toContain('TRUE');
		expect(String(warn.mock.calls[1][0])).not.toContain('yes');
	});

	it('reads the process environment by default', () => {
		const saved = process.env['GAUZY_CUSTOM_FIELDS_ENABLED'];
		try {
			delete process.env['GAUZY_CUSTOM_FIELDS_ENABLED'];
			expect(isCustomFieldsEnabled()).toBe(false);
			process.env['GAUZY_CUSTOM_FIELDS_ENABLED'] = 'true';
			expect(isCustomFieldsEnabled()).toBe(true);
		} finally {
			restoreEnvironment(saved);
		}
	});
});

function restoreEnvironment(saved: string | undefined): void {
	if (saved === undefined) {
		delete process.env['GAUZY_CUSTOM_FIELDS_ENABLED'];
		return;
	}
	process.env['GAUZY_CUSTOM_FIELDS_ENABLED'] = saved;
}
