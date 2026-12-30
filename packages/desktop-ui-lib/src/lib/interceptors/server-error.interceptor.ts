import { Injectable } from '@angular/core';
import {
	HttpRequest,
	HttpHandler,
	type HttpEvent,
	HttpInterceptor,
	HttpErrorResponse,
	HttpStatusCode
} from '@angular/common/http';
import { Observable, catchError, retry, throwError } from 'rxjs';
import { ErrorHandlerService } from '../services/error-handler.service';
import { Store } from '../services';
import { ElectronService } from '../electron/services';
import { SKIP_ERROR_NOTIFICATION } from './skip-error-notification.token';
import { isApiForbidden, SKIP_FORBIDDEN_NOTIFICATION } from './skip-forbidden-notification.token';
import { isApiNotFound, SKIP_NOT_FOUND_NOTIFICATION } from './skip-not-found-notification.token';

@Injectable()
export class ServerErrorInterceptor implements HttpInterceptor {
	constructor(
		private readonly _errorHandlerService: ErrorHandlerService,
		private readonly _electronService: ElectronService,
		private readonly _store: Store
	) {}
	intercept(request: HttpRequest<any>, next: HttpHandler): Observable<HttpEvent<any>> {
		return next.handle(request).pipe(
			retry(1),
			catchError((error: HttpErrorResponse) =>
				throwError(() => {
					if (!this._store.isOffline) {
						if (
							error.status >= HttpStatusCode.InternalServerError ||
							error.status < HttpStatusCode.Continue
						) {
							this._store.isOffline = true;
							this._store.serverConnection = 0;
							this._electronService.ipcRenderer.send('server-down');
						}
						const isExpectedNotFound =
							request.context.get(SKIP_NOT_FOUND_NOTIFICATION) && isApiNotFound(error);
						const isExpectedForbidden =
							request.context.get(SKIP_FORBIDDEN_NOTIFICATION) && isApiForbidden(error);
						if (
							!request.context.get(SKIP_ERROR_NOTIFICATION) &&
							!isExpectedNotFound &&
							!isExpectedForbidden
						) {
							this._errorHandlerService.handleError(error);
						}
					}
					return error;
				})
			)
		);
	}
}
