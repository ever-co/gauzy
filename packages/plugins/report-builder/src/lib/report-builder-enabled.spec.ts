import { isReportBuilderEnabled } from './report-builder-enabled';

describe('isReportBuilderEnabled', () => {
	it('is off when the variable is unset, empty or "false", without a warning', () => {
		const warn = jest.fn();
		expect(isReportBuilderEnabled({}, warn)).toBe(false);
		expect(isReportBuilderEnabled({ GAUZY_REPORT_BUILDER_ENABLED: '' }, warn)).toBe(false);
		expect(isReportBuilderEnabled({ GAUZY_REPORT_BUILDER_ENABLED: 'false' }, warn)).toBe(false);
		expect(warn).not.toHaveBeenCalled();
	});

	it('is on only for exactly "true"', () => {
		expect(isReportBuilderEnabled({ GAUZY_REPORT_BUILDER_ENABLED: 'true' })).toBe(true);
	});

	it('stays off and warns once per read for any other value, never repeating the value', () => {
		const warn = jest.fn();
		expect(isReportBuilderEnabled({ GAUZY_REPORT_BUILDER_ENABLED: 'TRUE' }, warn)).toBe(false);
		expect(isReportBuilderEnabled({ GAUZY_REPORT_BUILDER_ENABLED: '1' }, warn)).toBe(false);
		expect(isReportBuilderEnabled({ GAUZY_REPORT_BUILDER_ENABLED: 'yes' }, warn)).toBe(false);
		expect(warn).toHaveBeenCalledTimes(3);
		for (const [message] of warn.mock.calls) {
			expect(message).not.toContain('TRUE');
			expect(message).not.toContain('"1"');
			expect(message).not.toContain('yes');
		}
	});

	it('reads the process environment by default', () => {
		const saved = process.env['GAUZY_REPORT_BUILDER_ENABLED'];
		try {
			delete process.env['GAUZY_REPORT_BUILDER_ENABLED'];
			expect(isReportBuilderEnabled()).toBe(false);
			process.env['GAUZY_REPORT_BUILDER_ENABLED'] = 'true';
			expect(isReportBuilderEnabled()).toBe(true);
		} finally {
			if (saved === undefined) {
				delete process.env['GAUZY_REPORT_BUILDER_ENABLED'];
			} else {
				process.env['GAUZY_REPORT_BUILDER_ENABLED'] = saved;
			}
		}
	});
});
