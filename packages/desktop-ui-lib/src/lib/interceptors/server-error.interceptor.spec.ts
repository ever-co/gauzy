import { HttpContext, HttpErrorResponse, HttpHandler, HttpRequest } from '@angular/common/http';
import { firstValueFrom, throwError } from 'rxjs';
import { ServerErrorInterceptor } from './server-error.interceptor';
import { SKIP_FORBIDDEN_NOTIFICATION } from './skip-forbidden-notification.token';
import { SKIP_NOT_FOUND_NOTIFICATION } from './skip-not-found-notification.token';

/**
 * A lookup whose caller takes a 404 for "deleted" (the desktop timer's time log and time slot lookups) marks its
 * request with `SKIP_NOT_FOUND_NOTIFICATION`: its 404 shows no error toast, any other error of it still does.
 */
describe('ServerErrorInterceptor', () => {
	const errorHandler = { handleError: jest.fn() };
	const electron = { ipcRenderer: { send: jest.fn() } };
	let interceptor: ServerErrorInterceptor;

	beforeEach(() => {
		jest.clearAllMocks();
		const store = { isOffline: false };
		interceptor = new ServerErrorInterceptor(errorHandler as never, electron as never, store as never);
	});

	/** The API's own error body by default; a proxy in front of the API answers with a page instead. */
	const failingWith = (status: number, body: unknown = { statusCode: status }) => {
		const error = new HttpErrorResponse({ status, statusText: String(status), error: body });
		return { error, next: { handle: jest.fn(() => throwError(() => error)) } as unknown as HttpHandler };
	};

	const lookup = (marked: boolean) =>
		new HttpRequest('GET', '/api/timesheet/time-log/gone', {
			context: marked ? new HttpContext().set(SKIP_NOT_FOUND_NOTIFICATION, true) : new HttpContext()
		});

	it('shows no error toast for the 404 of a marked request, and hands the 404 to the caller', async () => {
		const { error, next } = failingWith(404);

		await expect(firstValueFrom(interceptor.intercept(lookup(true), next))).rejects.toBe(error);

		expect(errorHandler.handleError).not.toHaveBeenCalled();
	});

	it('still shows any other error of a marked request', async () => {
		const { error, next } = failingWith(403);

		await expect(firstValueFrom(interceptor.intercept(lookup(true), next))).rejects.toBe(error);

		expect(errorHandler.handleError).toHaveBeenCalledWith(error);
	});

	it('still shows a 404 of a marked request that is not the API answering (a proxy)', async () => {
		const { error, next } = failingWith(404, '<html><body>404 Not Found</body></html>');

		await expect(firstValueFrom(interceptor.intercept(lookup(true), next))).rejects.toBe(error);

		expect(errorHandler.handleError).toHaveBeenCalledWith(error);
	});

	it('still shows the 404 of an unmarked request', async () => {
		const { error, next } = failingWith(404);

		await expect(firstValueFrom(interceptor.intercept(lookup(false), next))).rejects.toBe(error);

		expect(errorHandler.handleError).toHaveBeenCalledWith(error);
	});
	/** A client list read by a role that may not read contacts: the caller takes the API's 403 for an empty list. */
	describe('a read marked SKIP_FORBIDDEN_NOTIFICATION', () => {
		const clients = (marked: boolean) =>
			new HttpRequest('GET', '/api/organization-contact/pagination', {
				context: marked ? new HttpContext().set(SKIP_FORBIDDEN_NOTIFICATION, true) : new HttpContext()
			});

		it('shows no error toast for its 403, and hands the 403 to the caller', async () => {
			const { error, next } = failingWith(403);

			await expect(firstValueFrom(interceptor.intercept(clients(true), next))).rejects.toBe(error);

			expect(errorHandler.handleError).not.toHaveBeenCalled();
		});

		it('still shows any other error of it, and a 403 that is not the API answering', async () => {
			// Not a 5xx: that one also marks the server down, which is the next spec's subject, not this one's.
			for (const [status, body] of [
				[400, undefined],
				[404, undefined],
				[403, '<html><body>403 Forbidden</body></html>']
			] as const) {
				errorHandler.handleError.mockClear();
				const { error, next } = failingWith(status, body ?? { statusCode: status });

				await expect(firstValueFrom(interceptor.intercept(clients(true), next))).rejects.toBe(error);

				expect(errorHandler.handleError).toHaveBeenCalledWith(error);
			}
		});

		it('still shows the 403 of an unmarked read', async () => {
			const { error, next } = failingWith(403);

			await expect(firstValueFrom(interceptor.intercept(clients(false), next))).rejects.toBe(error);

			expect(errorHandler.handleError).toHaveBeenCalledWith(error);
		});
	});
});
