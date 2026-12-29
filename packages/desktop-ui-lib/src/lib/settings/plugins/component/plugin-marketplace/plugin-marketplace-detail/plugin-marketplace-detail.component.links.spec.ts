import { PluginMarketplaceDetailComponent } from './plugin-marketplace-detail.component';

describe('PluginMarketplaceDetailComponent links of a plugin', () => {
	let open: jest.SpyInstance;

	beforeEach(() => {
		open = jest.spyOn(window, 'open').mockImplementation(() => null);
	});

	afterEach(() => open.mockRestore());

	/** Chooses an entry of the menu of a plugin, which only needs the plugin itself. */
	function choose(action: string, url: string): void {
		const component = Object.create(PluginMarketplaceDetailComponent.prototype);
		Object.defineProperty(component, 'plugin', { value: { id: 'plugin-1' } });
		component.onContextMenuItemSelect({ data: { action, url } });
	}

	it.each(['homepage', 'repository'])('opens the %s in a new tab', (action) => {
		choose(action, 'https://plugins.test/tracker');

		expect(open).toHaveBeenCalledWith('https://plugins.test/tracker', '_blank');
	});

	it.each(['homepage', 'repository'])('opens no script or file given as the %s', (action) => {
		choose(action, 'javascript:document.title');
		choose(action, 'data:text/html,plugin');
		choose(action, 'file:///etc/hosts');

		expect(open).not.toHaveBeenCalled();
	});
});
