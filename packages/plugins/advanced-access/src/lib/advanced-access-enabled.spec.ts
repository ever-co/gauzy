import { isAdvancedAccessEnabled } from './advanced-access-enabled';

describe('isAdvancedAccessEnabled', () => {
	it('is on only for exactly "true"', () => {
		expect(isAdvancedAccessEnabled({ GAUZY_ADVANCED_ACCESS_ENABLED: 'true' })).toBe(true);
		expect(isAdvancedAccessEnabled({ GAUZY_ADVANCED_ACCESS_ENABLED: 'false' })).toBe(false);
		expect(isAdvancedAccessEnabled({ GAUZY_ADVANCED_ACCESS_ENABLED: '' })).toBe(false);
		expect(isAdvancedAccessEnabled({ GAUZY_ADVANCED_ACCESS_ENABLED: ' true' })).toBe(false);
		expect(isAdvancedAccessEnabled({})).toBe(false);
	});

	it('stays off silently when unset, empty or false', () => {
		const warn = jest.fn();

		isAdvancedAccessEnabled({}, warn);
		isAdvancedAccessEnabled({ GAUZY_ADVANCED_ACCESS_ENABLED: '' }, warn);
		isAdvancedAccessEnabled({ GAUZY_ADVANCED_ACCESS_ENABLED: 'false' }, warn);

		expect(warn).not.toHaveBeenCalled();
	});

	it('reports any other value once, without repeating it', () => {
		const warn = jest.fn();

		expect(isAdvancedAccessEnabled({ GAUZY_ADVANCED_ACCESS_ENABLED: 'TRUE' }, warn)).toBe(false);
		expect(isAdvancedAccessEnabled({ GAUZY_ADVANCED_ACCESS_ENABLED: 'yes' }, warn)).toBe(false);
		expect(warn).toHaveBeenCalledTimes(2);
		expect(String(warn.mock.calls[0][0])).not.toContain('TRUE');
		expect(String(warn.mock.calls[1][0])).not.toContain('yes');
	});

	it('reads the process environment by default', () => {
		const saved = process.env['GAUZY_ADVANCED_ACCESS_ENABLED'];
		try {
			delete process.env['GAUZY_ADVANCED_ACCESS_ENABLED'];
			expect(isAdvancedAccessEnabled()).toBe(false);
			process.env['GAUZY_ADVANCED_ACCESS_ENABLED'] = 'true';
			expect(isAdvancedAccessEnabled()).toBe(true);
		} finally {
			restoreEnvironment(saved);
		}
	});
});

function restoreEnvironment(saved: string | undefined): void {
	if (saved === undefined) {
		delete process.env['GAUZY_ADVANCED_ACCESS_ENABLED'];
		return;
	}
	process.env['GAUZY_ADVANCED_ACCESS_ENABLED'] = saved;
}
