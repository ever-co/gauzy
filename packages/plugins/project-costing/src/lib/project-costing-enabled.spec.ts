import { isProjectCostingEnabled } from './project-costing-enabled';

describe('isProjectCostingEnabled', () => {
	it('is on only for exactly "true"', () => {
		expect(isProjectCostingEnabled({ GAUZY_PROJECT_COSTING_ENABLED: 'true' })).toBe(true);
		expect(isProjectCostingEnabled({ GAUZY_PROJECT_COSTING_ENABLED: 'false' })).toBe(false);
		expect(isProjectCostingEnabled({ GAUZY_PROJECT_COSTING_ENABLED: '' })).toBe(false);
		expect(isProjectCostingEnabled({ GAUZY_PROJECT_COSTING_ENABLED: ' true' })).toBe(false);
		expect(isProjectCostingEnabled({})).toBe(false);
	});

	it('stays off silently when unset, empty or false', () => {
		const warn = jest.fn();

		isProjectCostingEnabled({}, warn);
		isProjectCostingEnabled({ GAUZY_PROJECT_COSTING_ENABLED: '' }, warn);
		isProjectCostingEnabled({ GAUZY_PROJECT_COSTING_ENABLED: 'false' }, warn);

		expect(warn).not.toHaveBeenCalled();
	});

	it('reports any other value once, without repeating it', () => {
		const warn = jest.fn();

		expect(isProjectCostingEnabled({ GAUZY_PROJECT_COSTING_ENABLED: 'TRUE' }, warn)).toBe(false);
		expect(isProjectCostingEnabled({ GAUZY_PROJECT_COSTING_ENABLED: 'yes' }, warn)).toBe(false);
		expect(warn).toHaveBeenCalledTimes(2);
		expect(String(warn.mock.calls[0][0])).not.toContain('TRUE');
		expect(String(warn.mock.calls[1][0])).not.toContain('yes');
	});

	it('reads the process environment by default', () => {
		const saved = process.env['GAUZY_PROJECT_COSTING_ENABLED'];
		try {
			delete process.env['GAUZY_PROJECT_COSTING_ENABLED'];
			expect(isProjectCostingEnabled()).toBe(false);
			process.env['GAUZY_PROJECT_COSTING_ENABLED'] = 'true';
			expect(isProjectCostingEnabled()).toBe(true);
		} finally {
			restoreEnvironment(saved);
		}
	});
});

function restoreEnvironment(saved: string | undefined): void {
	if (saved === undefined) {
		delete process.env['GAUZY_PROJECT_COSTING_ENABLED'];
		return;
	}
	process.env['GAUZY_PROJECT_COSTING_ENABLED'] = saved;
}
