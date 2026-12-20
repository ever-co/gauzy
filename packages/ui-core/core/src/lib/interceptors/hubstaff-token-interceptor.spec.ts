import { HTTP_INTERCEPTORS, HttpClient, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { HubstaffErrorCode } from '@gauzy/contracts';
import { HUBSTAFF_AUTHORIZE_AGAIN_ROUTE, HubstaffTokenInterceptor } from './hubstaff-token-interceptor';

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
