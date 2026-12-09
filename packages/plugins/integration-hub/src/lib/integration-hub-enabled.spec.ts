import { isIntegrationHubEnabled } from './integration-hub-enabled';

describe('isIntegrationHubEnabled', () => {
	it('is on only for exactly "true"', () => {
		expect(isIntegrationHubEnabled({ GAUZY_INTEGRATION_HUB_ENABLED: 'true' })).toBe(true);
		expect(isIntegrationHubEnabled({ GAUZY_INTEGRATION_HUB_ENABLED: 'false' })).toBe(false);
		expect(isIntegrationHubEnabled({ GAUZY_INTEGRATION_HUB_ENABLED: '' })).toBe(false);
		expect(isIntegrationHubEnabled({})).toBe(false);
	});

	it('stays off silently when unset, empty or false', () => {
		const warn = jest.fn();

		isIntegrationHubEnabled({}, warn);
		isIntegrationHubEnabled({ GAUZY_INTEGRATION_HUB_ENABLED: '' }, warn);
		isIntegrationHubEnabled({ GAUZY_INTEGRATION_HUB_ENABLED: 'false' }, warn);

		expect(warn).not.toHaveBeenCalled();
	});

	it('reports any other value once, without repeating it', () => {
		const warn = jest.fn();

		expect(isIntegrationHubEnabled({ GAUZY_INTEGRATION_HUB_ENABLED: 'TRUE' }, warn)).toBe(false);
		expect(isIntegrationHubEnabled({ GAUZY_INTEGRATION_HUB_ENABLED: 'yes' }, warn)).toBe(false);
		expect(warn).toHaveBeenCalledTimes(2);
		expect(String(warn.mock.calls[0][0])).not.toContain('TRUE');
		expect(String(warn.mock.calls[1][0])).not.toContain('yes');
	});
});
