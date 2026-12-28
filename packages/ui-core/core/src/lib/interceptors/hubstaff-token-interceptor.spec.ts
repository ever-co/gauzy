import {
	HTTP_INTERCEPTORS,
	HttpClient,
	HttpContext,
	provideHttpClient,
	withInterceptorsFromDi
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { HubstaffErrorCode } from '@gauzy/contracts';
import { AuthService } from '../services/auth/auth.service';
import { Store } from '../services/store/store.service';
import { AuthRefreshInterceptor } from './auth-refresh.interceptor';
import {
	HUBSTAFF_AUTHORIZE_AGAIN_ROUTE,
	HUBSTAFF_STAY_ON_EXPIRED_AUTHORIZATION,
	HubstaffTokenInterceptor
} from './hubstaff-token-interceptor';

/**
 * The page never renews a Hubstaff token: the server does. An expired authorization sends the user to authorize
 * again; every other answer, a plain 401 included, passes through untouched and is never retried with a token.
 */
describe('HubstaffTokenInterceptor', () => {
	let http: HttpClient;
	let backend: HttpTestingController;
	let navigate: jest.Mock;

	beforeEach(() => {
		navigate = jest.fn();
		TestBed.configureTestingModule({
			providers: [
				provideHttpClient(withInterceptorsFromDi()),
				provideHttpClientTesting(),
				{ provide: Router, useValue: { navigate } },
				{ provide: HTTP_INTERCEPTORS, useClass: HubstaffTokenInterceptor, multi: true }
			]
		});
		http = TestBed.inject(HttpClient);
		backend = TestBed.inject(HttpTestingController);
	});

	afterEach(() => backend.verify());

	function fail(url: string, status: number, body: object) {
		const errors: unknown[] = [];
		http.get(url).subscribe({ error: (error) => errors.push(error) });
		backend.expectOne(url).flush(body, { status, statusText: 'Refused' });
		return errors;
	}

	it('sends the user to authorize again when the authorization has expired, and passes the error on', () => {
		const errors = fail('/api/integration/hubstaff/organizations', 401, {
			statusCode: 401,
			code: HubstaffErrorCode.AUTHORIZATION_EXPIRED
		});

		expect(navigate).toHaveBeenCalledWith(HUBSTAFF_AUTHORIZE_AGAIN_ROUTE);
		expect(errors).toHaveLength(1);
	});

	it('leaves the user on a page that says itself that the authorization has expired, and passes the error on', () => {
		const url = '/api/integration/hubstaff/organizations';
		const errors: unknown[] = [];
		const context = new HttpContext().set(HUBSTAFF_STAY_ON_EXPIRED_AUTHORIZATION, true);

		http.get(url, { context }).subscribe({ error: (error) => errors.push(error) });
		backend
			.expectOne(url)
			.flush({ code: HubstaffErrorCode.AUTHORIZATION_EXPIRED }, { status: 401, statusText: 'Unauthorized' });

		expect(navigate).not.toHaveBeenCalled();
		expect(errors).toHaveLength(1);
	});

	it('passes a plain 401 on without renewing anything or calling again', () => {
		const errors = fail('/api/integration/hubstaff/organizations', 401, { statusCode: 401 });

		expect(navigate).not.toHaveBeenCalled();
		expect(errors).toHaveLength(1);
		backend.expectNone((request) => request.url.includes('refresh-token'));
	});

	it('leaves the answers of other routes alone', () => {
		const errors = fail('/api/employee', 401, { statusCode: 401, code: HubstaffErrorCode.AUTHORIZATION_EXPIRED });

		expect(navigate).not.toHaveBeenCalled();
		expect(errors).toHaveLength(1);
	});
});

/**
 * In the app, HubstaffTokenInterceptor is registered before AuthRefreshInterceptor, so the session refresh sees the
 * answer first: an expired Hubstaff authorization must reach the Hubstaff interceptor as it was, with no Gauzy
 * session refresh on the way.
 */
describe('HubstaffTokenInterceptor with the session refresh, in the app’s order', () => {
	let http: HttpClient;
	let backend: HttpTestingController;
	let navigate: jest.Mock;
	let refreshToken: jest.Mock;

	beforeEach(() => {
		navigate = jest.fn().mockResolvedValue(true);
		refreshToken = jest.fn().mockRejectedValue(new Error('not expected'));
		TestBed.configureTestingModule({
			providers: [
				provideHttpClient(withInterceptorsFromDi()),
				provideHttpClientTesting(),
				{ provide: Store, useValue: { token: 'a.session.token', refresh_token: 'a.session.refresh' } },
				{ provide: AuthService, useValue: { refreshToken } },
				{
					provide: Router,
					useValue: { url: '/pages/integrations/hubstaff', navigate, getCurrentNavigation: () => null, serializeUrl: String }
				},
				{ provide: HTTP_INTERCEPTORS, useClass: HubstaffTokenInterceptor, multi: true },
				{ provide: HTTP_INTERCEPTORS, useClass: AuthRefreshInterceptor, multi: true }
			]
		});
		http = TestBed.inject(HttpClient);
		backend = TestBed.inject(HttpTestingController);
	});

	afterEach(() => backend.verify());

	it('sends the user to authorize the connection again, without refreshing the Gauzy session', async () => {
		const url = '/api/integration/hubstaff/organizations';
		const failed = new Promise<any>((resolve) => http.get(url).subscribe({ error: resolve }));

		backend.expectOne(url).flush({ statusCode: 401, code: HubstaffErrorCode.AUTHORIZATION_EXPIRED }, { status: 401, statusText: 'Unauthorized' });
		const error = await failed;

		expect(error.error.code).toBe(HubstaffErrorCode.AUTHORIZATION_EXPIRED);
		expect(refreshToken).not.toHaveBeenCalled();
		expect(navigate).toHaveBeenCalledWith(HUBSTAFF_AUTHORIZE_AGAIN_ROUTE);
		expect(navigate).not.toHaveBeenCalledWith(['/auth/login'], expect.anything());
	});
});
