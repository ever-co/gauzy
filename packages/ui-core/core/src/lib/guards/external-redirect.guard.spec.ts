import { convertToParamMap } from '@angular/router';
import { environment } from '@gauzy/ui-config';
import { ExternalRedirectGuard } from './external-redirect.guard';

describe('ExternalRedirectGuard', () => {
	const cloudApp = environment.GAUZY_CLOUD_APP;
	let openMock: jest.SpyInstance;

	const activate = (params: Record<string, string>) => {
		const route = { paramMap: convertToParamMap(params) } as any;
		return new ExternalRedirectGuard().canActivate(route);
	};

	beforeEach(() => {
		environment.GAUZY_CLOUD_APP = 'https://cloud.gauzy.test';
		openMock = jest.spyOn(window, 'open').mockReturnValue(null);
	});

	afterEach(() => {
		environment.GAUZY_CLOUD_APP = cloudApp;
		openMock.mockRestore();
	});

	it('opens the import page of the cloud app and stays on the current page', () => {
		const redirect = 'https://cloud.gauzy.test/#/pages/settings/import-export/import?token=t&userId=u';

		expect(activate({ redirect })).toBe(false);
		expect(openMock).toHaveBeenCalledWith(redirect, '_blank');
	});

	it.each([
		['javascript:run()'],
		['data:text/html,x'],
		['https://other.test/'],
		['https://cloud.gauzy.test.other.test/'],
		['//other.test/']
	])('opens nothing for %p', (redirect) => {
		expect(activate({ redirect })).toBe(false);
		expect(openMock).not.toHaveBeenCalled();
	});

	it('lets the page open when no link is given', () => {
		expect(activate({})).toBe(true);
		expect(openMock).not.toHaveBeenCalled();
	});
});
