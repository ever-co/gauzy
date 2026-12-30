import { convertToParamMap } from '@angular/router';
import { of } from 'rxjs';
import { appReturnPath, NgxAuthComponent } from './auth.component';

/**
 * The "Back" link of the sign-in pages returns to `returnUrl`, a query parameter of the link the page was opened with.
 * It follows a path of this application only, inside the router; any other value counts as no return URL.
 */
describe('the Back link of the sign-in pages', () => {
	afterEach(() => jest.restoreAllMocks());

	/** The component, opened with `returnUrl`, and the router it navigates with. */
	function openedWith(returnUrl: string | null) {
		const router = { url: '/auth/login', events: of(), navigate: jest.fn(), navigateByUrl: jest.fn() };
		const route = {
			snapshot: { queryParamMap: convertToParamMap(returnUrl === null ? {} : { returnUrl }) },
			queryParams: of({})
		};
		const auth = { onAuthenticationChange: () => of(false) };
		const component = new NgxAuthComponent(auth as any, {} as any, router as any, route as any);
		return { component, router };
	}

	it('returns to a page of this application, with its query string', () => {
		const { component, router } = openedWith('/pages/tasks?status=open');

		component.goBack();

		expect(router.navigateByUrl).toHaveBeenCalledWith('/pages/tasks?status=open', { replaceUrl: true });
	});

	it.each([
		'javascript:alert(1)',
		' javascript:alert(1)',
		'JaVaScRiPt:alert(1)',
		'data:text/html,<script>alert(1)</script>',
		'https://other.example/login',
		'//other.example/login',
		'/\\other.example/login',
		'other.example'
	])('neither opens nor navigates to %s', (returnUrl) => {
		const before = window.location.href;
		const { component, router } = openedWith(returnUrl);
		const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);

		component.goBack();

		// The value is treated as no return URL at all: nothing is assigned to `window.location`
		expect(router.navigate).not.toHaveBeenCalled();
		expect(router.navigateByUrl).not.toHaveBeenCalled();
		expect(errors.mock.calls).toEqual([['No return URL provided.']]);
		expect(window.location.href).toBe(before);
	});

	it('does nothing without a returnUrl', () => {
		const { component, router } = openedWith(null);
		jest.spyOn(console, 'error').mockImplementation(() => undefined);

		component.goBack();

		expect(router.navigate).not.toHaveBeenCalled();
		expect(router.navigateByUrl).not.toHaveBeenCalled();
	});
});

describe('appReturnPath', () => {
	it('keeps a path of this application', () => {
		expect(appReturnPath('/pages/dashboard')).toBe('/pages/dashboard');
		expect(appReturnPath('/pages/tasks?status=open')).toBe('/pages/tasks?status=open');
	});

	it('drops anything else', () => {
		for (const value of [null, undefined, '', 'javascript:alert(1)', 'https://other.example', '//other.example']) {
			expect(appReturnPath(value)).toBeNull();
		}
	});
});
