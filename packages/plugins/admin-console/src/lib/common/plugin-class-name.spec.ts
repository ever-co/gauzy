import { pluginClassName } from './plugin-class-name';

class MarketplacePlugin {}

describe('pluginClassName', () => {
	it('names a plugin by its class, and a dynamic module by its module', () => {
		expect(pluginClassName(MarketplacePlugin)).toBe('MarketplacePlugin');
		expect(pluginClassName({ module: MarketplacePlugin })).toBe('MarketplacePlugin');
	});

	it('names a class with no name unknown, as @gauzy/plugin names its contributions', () => {
		const anonymous = (() => class {})();

		expect(anonymous.name).toBe('');
		expect(pluginClassName(anonymous)).toBe('unknown');
		expect(pluginClassName({ module: anonymous })).toBe('unknown');
	});
});
