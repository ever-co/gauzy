import { HttpErrorResponse } from '@angular/common/http';
import { defer, firstValueFrom, Observable, of, throwError } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { SKIP_FORBIDDEN_NOTIFICATION } from '../interceptors/skip-forbidden-notification.token';
import { TimeTrackerService } from './time-tracker.service';

/**
 * Reading the organization's clients takes ORG_CONTACT_VIEW, and a role may track time without it. The timer's client
 * lists then answer "no client": no request when the role is known to lack the permission, and the API's refusal read
 * as an empty list, with no error toast, when it is not known yet.
 */
describe('TimeTrackerService, the client lists of a role that may not read contacts', () => {
	/** Each subscription to what `get` returns is one request to the API, as with `HttpClient`. */
	const request = jest.fn<Observable<unknown>, []>();
	const http = { get: jest.fn(() => defer(() => request())) };
	let cached: unknown;
	const cache = {
		getValue: jest.fn(() => cached),
		setValue: jest.fn((value) => (cached = value)),
		clear: jest.fn(() => (cached = null))
	};
	let permissions: { permission: string; enabled: boolean }[];
	let service: TimeTrackerService;

	beforeEach(() => {
		jest.clearAllMocks();
		// Answers queued by one spec must not reach the next.
		request.mockReset();
		cached = null;
		permissions = [];
		service = Object.create(TimeTrackerService.prototype);
		Object.assign(service, {
			http,
			_clientCacheService: cache,
			_store: {
				get userRolePermissions() {
					return permissions;
				},
				hasPermission: (permission: PermissionsEnum) =>
					permissions.some((p) => p.permission === permission && p.enabled)
			}
		});
	});

	const role = (...granted: PermissionsEnum[]) =>
		(permissions = [PermissionsEnum.TIME_TRACKER, ...granted].map((permission) => ({ permission, enabled: true })));

	const failWith = (status: number, error: unknown = { statusCode: status, message: String(status) }) =>
		throwError(() => new HttpErrorResponse({ status, statusText: String(status), error }));

	const PAGE = { items: [{ id: 'client-1' }], total: 1 };
	const requestContext = () => http.get.mock.calls[0][1].context;

	describe.each([
		['getClient', () => service.getClient({ organizationId: 'o', employeeId: 'e' }), [{ id: 'client-1' }], []],
		[
			'getPaginatedClients',
			() => service.getPaginatedClients({ organizationId: 'o' }),
			PAGE,
			{ items: [], total: 0 }
		]
	])('%s', (_name, read, answer, empty) => {
		it('makes no request, and answers no client, for a role without ORG_CONTACT_VIEW', async () => {
			role();

			await expect(read()).resolves.toEqual(empty);
			expect(http.get).not.toHaveBeenCalled();
		});

		it('reads the clients for a role with it', async () => {
			role(PermissionsEnum.ORG_CONTACT_VIEW);
			request.mockReturnValue(of(answer));

			await expect(read()).resolves.toEqual(answer);
			expect(requestContext().get(SKIP_FORBIDDEN_NOTIFICATION)).toBe(true);
		});

		it('asks the API while the role is not known yet, and reads its refusal as no client', async () => {
			request.mockReturnValue(failWith(403));

			await expect(read()).resolves.toEqual(empty);
			expect(request).toHaveBeenCalledTimes(1);
		});

		it('gives the cache’s own copy no error either, so nothing reports the refusal', async () => {
			request.mockReturnValue(failWith(403));

			await read();

			// The cache stores the answer it was given (in local storage too) by reading it like any other subscriber.
			await expect(firstValueFrom(cache.setValue.mock.calls[0][0])).resolves.toEqual(empty);
		});

		it('does not keep a refusal: the next read asks again', async () => {
			request.mockReturnValueOnce(failWith(403)).mockReturnValueOnce(of(answer));

			await expect(read()).resolves.toEqual(empty);
			// The cache is cleared once the refused answer has gone out to its subscribers.
			await new Promise((resolve) => setTimeout(resolve));
			expect(cache.clear).toHaveBeenCalled();
			await expect(read()).resolves.toEqual(answer);
			expect(request).toHaveBeenCalledTimes(2);
		});

		it('still fails on any other error, and keeps the cache', async () => {
			request.mockReturnValue(failWith(500));

			await expect(read()).rejects.toMatchObject({ status: 500 });
			await new Promise((resolve) => setTimeout(resolve));
			expect(cache.clear).not.toHaveBeenCalled();
		});

		it('still fails on a 403 that is not the API answering (a proxy)', async () => {
			request.mockReturnValue(failWith(403, '<html><body>403 Forbidden</body></html>'));

			await expect(read()).rejects.toMatchObject({ status: 403 });
		});
	});
});
