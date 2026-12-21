import { Injectable } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom, from, Observable, throwError } from 'rxjs';
import { tap, catchError, switchMap } from 'rxjs/operators';
import { TranslateService } from '@ngx-translate/core';
import {
	ITask,
	IGetTaskOptions,
	IGetTaskByEmployeeOptions,
	IPagination,
	IEmployee,
	IOrganization
} from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import { TranslationBaseComponent } from '@gauzy/ui-core/i18n';
import { ToastrService } from '../notification';
import { Store } from '../store/store.service';
import { TaskTrashService } from './task-trash.service';

@Injectable({
	providedIn: 'root'
})
export class TasksService extends TranslationBaseComponent {
	private readonly API_URL = `${API_PREFIX}/tasks`;

	constructor(
		private readonly _http: HttpClient,
		private readonly toastrService: ToastrService,
		translateService: TranslateService,
		private readonly _store: Store,
		private readonly _trash: TaskTrashService
	) {
		super(translateService);
	}

	getAllTasks(where: IGetTaskOptions, relations: string[] = []): Observable<IPagination<ITask>> {
		return this._http
			.get<IPagination<ITask>>(this.API_URL, {
				params: toParams({ relations, where })
			})
			.pipe(catchError((error) => this.errorHandler(error)));
	}

	getAllTasksByEmployee(id: IEmployee['id'], options: IGetTaskByEmployeeOptions) {
		return firstValueFrom(
			this._http
				.get<ITask[]>(`${this.API_URL}/employee/${id}`, {
					params: toParams(options)
				})
				.pipe(catchError((error) => this.errorHandler(error)))
		);
	}

	getMyTasks(findInput: IGetTaskOptions = {}): Observable<IPagination<ITask>> {
		const data = JSON.stringify({
			findInput
		});
		return this._http
			.get<IPagination<ITask>>(`${this.API_URL}/me`, {
				params: { data }
			})
			.pipe(catchError((error) => this.errorHandler(error)));
	}

	getTeamTasks(findInput: IGetTaskOptions = {}, employeeId = ''): Observable<IPagination<ITask>> {
		const data = JSON.stringify({
			relations: ['project', 'tags', 'members', 'members.user', 'teams'],
			findInput,
			employeeId
		});
		return this._http
			.get<IPagination<ITask>>(`${this.API_URL}/team`, {
				params: { data }
			})
			.pipe(catchError((error) => this.errorHandler(error)));
	}

	/**
	 * One task by id. `relations` names the relations to join (the full-width task page loads the ones
	 * its View reads); none by default, as before.
	 */
	getById(id: string, relations: string[] = []) {
		return firstValueFrom(
			this._http.get<ITask>(`${this.API_URL}/${id}`, {
				...(relations.length ? { params: toParams({ relations }) } : {})
			})
		);
	}

	createTask(task): Observable<ITask> {
		return this._http.post<ITask>(this.API_URL, task).pipe(
			tap(() => this.toastrService.success('TASKS_PAGE.TASK_ADDED')),
			catchError((error) => this.errorHandler(error))
		);
	}

	editTask(task: ITask): Observable<ITask> {
		return this._http.put<ITask>(`${this.API_URL}/${task.id}`, task).pipe(
			tap(() => this.toastrService.success('TASKS_PAGE.TASK_UPDATED')),
			catchError((error) => this.errorHandler(error))
		);
	}

	/**
	 * Deletes a task: to the trash where the platform keeps one (`GAUZY_TASK_TRASH_ENABLED`, learned from one read of
	 * the trash per organization), for good otherwise, as before. When the platform gives no clear answer about its
	 * trash, nothing is deleted and the error is shown: a passing failure never deletes a task for good.
	 *
	 * @param organization The task's organization, whose trash decides the path. Defaults to the selected one; a
	 * caller that asked for a confirmation passes the organization it asked in.
	 */
	deleteTask(
		id: string,
		organization: Pick<IOrganization, 'id' | 'tenantId'> = this._store?.selectedOrganization
	): Observable<void> {
		const hasTrash = this._trash
			? this._trash.isEnabled(organization?.id, organization?.tenantId ?? this._store?.user?.tenantId)
			: Promise.resolve(false);
		return from(hasTrash).pipe(
			switchMap((toTrash) =>
				this._http
					.delete<void>(toTrash ? `${this.API_URL}/${id}/soft` : `${this.API_URL}/${id}`)
					.pipe(
						tap(() =>
							this.toastrService.success(toTrash ? 'TASKS_PAGE.TASK_MOVED_TO_TRASH' : 'TASKS_PAGE.TASK_DELETED')
						)
					)
			),
			catchError((error) => this.errorHandler(error))
		);
	}

	errorHandler(error: HttpErrorResponse) {
		this.toastrService.danger(error.message, this.getTranslation('TOASTR.TITLE.ERROR'));

		return throwError(error.message);
	}

	getMaxTaskNumber(options: IGetTaskOptions): Observable<number> {
		return this._http.get<number>(`${API_PREFIX}/tasks/max-number`, {
			params: toParams(options)
		});
	}
}
