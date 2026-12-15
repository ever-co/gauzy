import { Injectable } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Observable, throwError } from 'rxjs';
import { ID, ITask, IOrganizationSprint, IGetSprintsOptions, IPagination } from '@gauzy/contracts';
import { tap, catchError } from 'rxjs/operators';
import { firstValueFrom } from 'rxjs';
import { TranslateService } from '@ngx-translate/core';
import { API_PREFIX } from '@gauzy/ui-core/common';
import { TranslationBaseComponent } from '@gauzy/ui-core/i18n';
import { ToastrService } from '../notification';

@Injectable({
	providedIn: 'root'
})
export class SprintService extends TranslationBaseComponent {
	private readonly API_URL = `${API_PREFIX}/organization-sprint`;

	constructor(readonly _http: HttpClient, readonly toastrService: ToastrService, translateService: TranslateService) {
		super(translateService);
	}

	/**
	 * @param findInput Which sprints, e.g. a project's.
	 * @param relations What to load with each sprint: by default its tasks; `[]` for the sprints alone.
	 */
	getAllSprints(findInput: IGetSprintsOptions = {}, relations: string[] = ['tasks']): Observable<any> {
		const data = JSON.stringify({
			relations,
			findInput
		});
		return this._http
			.get<any>(this.API_URL, {
				params: { data }
			})
			.pipe(catchError((error) => this.errorHandler(error)));
	}

	/**
	 * [GARD] The organization's sprints alone (sprints belong to the organization, not to a project), for a default
	 * that must not get in the way: when they cannot be read the answer is none, and nothing is announced.
	 */
	async getOrganizationSprints(organizationId: ID, tenantId?: ID): Promise<IOrganizationSprint[]> {
		const data = JSON.stringify({ relations: [], findInput: { organizationId, ...(tenantId ? { tenantId } : {}) } });
		try {
			const answer = await firstValueFrom(
				this._http.get<IPagination<IOrganizationSprint>>(this.API_URL, { params: { data } })
			);
			return answer?.items ?? [];
		} catch {
			return [];
		}
	}

	getById(id: string) {
		return firstValueFrom(this._http.get<ITask>(`${this.API_URL}/${id}`));
	}

	createSprint(sprint: IOrganizationSprint): Observable<IOrganizationSprint> {
		return this._http.post<IOrganizationSprint>(this.API_URL, sprint).pipe(
			tap(() => {
				this.toastrService.success(this.getTranslation('SPRINTS_PAGE.SPRINT_ADDED'));
			}),
			catchError((error) => this.errorHandler(error))
		);
	}

	editSprint(sprintId: string, sprint: Partial<IOrganizationSprint>): Observable<IOrganizationSprint> {
		return this._http.put<IOrganizationSprint>(`${this.API_URL}/${sprintId}`, sprint).pipe(
			tap(() => this.toastrService.success(this.getTranslation('SPRINTS_PAGE.SPRINT_UPDATED'))),
			catchError((error) => this.errorHandler(error))
		);
	}

	deleteSprint(id: string): Observable<void> {
		return this._http.delete<void>(`${this.API_URL}/${id}`).pipe(
			tap(() => this.toastrService.success(this.getTranslation('SPRINTS_PAGE.SPRINT_DELETED'))),
			catchError((error) => this.errorHandler(error))
		);
	}

	private errorHandler(error: HttpErrorResponse) {
		this.toastrService.danger(error);
		return throwError(error.message);
	}
}
