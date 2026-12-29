import { CallHandler, ExecutionContext, Injectable } from '@nestjs/common';
import { Observable } from 'rxjs';
import { requestNamesRelation } from '../core/util/request-relations.helper';
import { leadsToProjectOfWork } from './hidden-projects';
import { HiddenProjectsInterceptor } from './hidden-projects.interceptor';

/**
 * Withholds the projects the caller may not see, as {@link HiddenProjectsInterceptor} does on the routes it is put on,
 * from any answer whose request reaches a project by the work of someone: an employee's assignments, tasks and modules.
 *
 * Registered once, for the whole application (`APP_INTERCEPTOR` in `OrganizationProjectModule`): an employee is reached
 * from most records. A request that names no such relation is answered as before, and reads no hidden project.
 */
@Injectable()
export class HiddenProjectsOfWorkInterceptor extends HiddenProjectsInterceptor {
	override intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
		if (!requestNamesRelation(context, leadsToProjectOfWork)) {
			return next.handle();
		}
		return super.intercept(context, next);
	}
}
