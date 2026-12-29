import { isAccountingEnabled } from './accounting-enabled';

describe('isAccountingEnabled', () => {
	it('is off when the variable is unset, empty or "false", without a warning', () => {
		const warn = jest.fn();
		expect(isAccountingEnabled({}, warn)).toBe(false);
		expect(isAccountingEnabled({ GAUZY_ACCOUNTING_ENABLED: '' }, warn)).toBe(false);
		expect(isAccountingEnabled({ GAUZY_ACCOUNTING_ENABLED: 'false' }, warn)).toBe(false);
		expect(warn).not.toHaveBeenCalled();
	});

	it('is on only for exactly "true"', () => {
		expect(isAccountingEnabled({ GAUZY_ACCOUNTING_ENABLED: 'true' })).toBe(true);
	});

	it('stays off and warns once per read for any other value, never repeating the value', () => {
		const warn = jest.fn();
		expect(isAccountingEnabled({ GAUZY_ACCOUNTING_ENABLED: 'TRUE' }, warn)).toBe(false);
		expect(isAccountingEnabled({ GAUZY_ACCOUNTING_ENABLED: '1' }, warn)).toBe(false);
		expect(isAccountingEnabled({ GAUZY_ACCOUNTING_ENABLED: 'yes' }, warn)).toBe(false);
		expect(warn).toHaveBeenCalledTimes(3);
		for (const [message] of warn.mock.calls) {
			expect(message).not.toContain('TRUE');
			expect(message).not.toContain('"1"');
			expect(message).not.toContain('yes');
		}
	});

	it('reads the process environment by default', () => {
		const saved = process.env['GAUZY_ACCOUNTING_ENABLED'];
		try {
			delete process.env['GAUZY_ACCOUNTING_ENABLED'];
			expect(isAccountingEnabled()).toBe(false);
			process.env['GAUZY_ACCOUNTING_ENABLED'] = 'true';
			expect(isAccountingEnabled()).toBe(true);
		} finally {
			if (saved === undefined) {
				delete process.env['GAUZY_ACCOUNTING_ENABLED'];
			} else {
				process.env['GAUZY_ACCOUNTING_ENABLED'] = saved;
			}
		}
	});
});
