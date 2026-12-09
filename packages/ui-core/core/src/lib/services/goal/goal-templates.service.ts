import { Injectable } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import {
	IBasePerTenantAndOrganizationEntityModel,
	ID,
	IGoalTemplate,
	IKeyResultTemplate,
	IGoalKPITemplate,
	IGoalTemplateFind,
	IPagination
} from '@gauzy/contracts';
import { catchError } from 'rxjs/operators';
import { firstValueFrom, throwError } from 'rxjs';
import { API_PREFIX } from '@gauzy/ui-core/common';
import { ToastrService } from '../notification';
import { findArchivedRecords } from './archived-records';

interface IGoalTemplateResponse {
	items: IGoalTemplate[];
	count: number;
}

/**
 * Goal templates, their key result templates and the KPI templates those can measure.
 *
 * Writes reject with the server's error as it came: the caller reports it.
 */
@Injectable({
	providedIn: 'root'
})
export class GoalTemplatesService {
	private readonly GOAL_URL = `${API_PREFIX}/goal-templates`;
	private readonly KEYRESULT_URL = `${API_PREFIX}/key-result-templates`;
	private readonly GOAL_KPI_URL = `${API_PREFIX}/goal-kpi-template`;

	constructor(private _http: HttpClient, private toastrService: ToastrService) {}

	// Goal templates
	createGoalTemplate(goalTemplate: Partial<IGoalTemplate>): Promise<IGoalTemplate> {
		return firstValueFrom(this._http.post<IGoalTemplate>(`${this.GOAL_URL}`, goalTemplate));
	}

	getAllGoalTemplates(findInput?: IGoalTemplateFind): Promise<IGoalTemplateResponse> {
		const data = JSON.stringify({ findInput });
		return firstValueFrom(
			this._http
				.get<IGoalTemplateResponse>(`${this.GOAL_URL}`, {
					params: { data }
				})
				.pipe(catchError((error) => this.errorHandler(error)))
		);
	}

	updateGoalTemplate(id: ID, goalTemplate: Partial<IGoalTemplate>): Promise<any> {
		return firstValueFrom(this._http.put(`${this.GOAL_URL}/${id}`, goalTemplate));
	}

	/** Deletes a goal template for good, and its key result templates with it. */
	deleteGoalTemplate(id: ID): Promise<any> {
		return firstValueFrom(this._http.delete(`${this.GOAL_URL}/${id}`));
	}

	/** Archives a goal template: it leaves the lists until {@link restoreGoalTemplate} brings it back. */
	archiveGoalTemplate(id: ID): Promise<IGoalTemplate> {
		return firstValueFrom(this._http.delete<IGoalTemplate>(`${this.GOAL_URL}/${id}/soft`));
	}

	restoreGoalTemplate(id: ID): Promise<IGoalTemplate> {
		return firstValueFrom(this._http.put<IGoalTemplate>(`${this.GOAL_URL}/${id}/recover`, {}));
	}

	getArchivedGoalTemplates(scope: IBasePerTenantAndOrganizationEntityModel): Promise<IGoalTemplate[]> {
		return findArchivedRecords<IGoalTemplate>(this._http, this.GOAL_URL, scope, ['keyResults', 'keyResults.kpi']);
	}

	// Key result templates
	createKeyResultTemplate(keyResultTemplate: Partial<IKeyResultTemplate>): Promise<IKeyResultTemplate> {
		return firstValueFrom(this._http.post<IKeyResultTemplate>(`${this.KEYRESULT_URL}`, keyResultTemplate));
	}

	getAllKeyResultTemplates(
		findInput: Partial<Pick<IKeyResultTemplate, 'id' | 'organizationId' | 'tenantId' | 'goalId' | 'kpiId'>>,
		relations: string[] = []
	): Promise<IPagination<IKeyResultTemplate>> {
		const data = JSON.stringify({ findInput, relations });
		return firstValueFrom(
			this._http.get<IPagination<IKeyResultTemplate>>(`${this.KEYRESULT_URL}`, { params: { data } })
		);
	}

	updateKeyResultTemplate(id: ID, keyResultTemplate: Partial<IKeyResultTemplate>): Promise<any> {
		return firstValueFrom(this._http.put(`${this.KEYRESULT_URL}/${id}`, keyResultTemplate));
	}

	deleteKeyResultTemplate(id: ID): Promise<any> {
		return firstValueFrom(this._http.delete(`${this.KEYRESULT_URL}/${id}`));
	}

	// KPI templates
	createGoalKpiTemplate(goalKpiTemplate: Partial<IGoalKPITemplate>): Promise<IGoalKPITemplate> {
		return firstValueFrom(this._http.post<IGoalKPITemplate>(`${this.GOAL_KPI_URL}`, goalKpiTemplate));
	}

	getAllGoalKpiTemplates(
		findInput: Partial<Pick<IGoalKPITemplate, 'id' | 'organizationId' | 'tenantId'>>,
		relations: string[] = []
	): Promise<IPagination<IGoalKPITemplate>> {
		const data = JSON.stringify({ findInput, relations });
		return firstValueFrom(
			this._http.get<IPagination<IGoalKPITemplate>>(`${this.GOAL_KPI_URL}`, { params: { data } })
		);
	}

	updateGoalKpiTemplate(id: ID, goalKpiTemplate: Partial<IGoalKPITemplate>): Promise<any> {
		return firstValueFrom(this._http.put(`${this.GOAL_KPI_URL}/${id}`, goalKpiTemplate));
	}

	deleteGoalKpiTemplate(id: ID): Promise<any> {
		return firstValueFrom(this._http.delete(`${this.GOAL_KPI_URL}/${id}`));
	}

	/** Archives a KPI template: it leaves the lists until {@link restoreGoalKpiTemplate} brings it back. */
	archiveGoalKpiTemplate(id: ID): Promise<IGoalKPITemplate> {
		return firstValueFrom(this._http.delete<IGoalKPITemplate>(`${this.GOAL_KPI_URL}/${id}/soft`));
	}

	restoreGoalKpiTemplate(id: ID): Promise<IGoalKPITemplate> {
		return firstValueFrom(this._http.put<IGoalKPITemplate>(`${this.GOAL_KPI_URL}/${id}/recover`, {}));
	}

	getArchivedGoalKpiTemplates(scope: IBasePerTenantAndOrganizationEntityModel): Promise<IGoalKPITemplate[]> {
		return findArchivedRecords<IGoalKPITemplate>(this._http, this.GOAL_KPI_URL, scope);
	}

	errorHandler(error: HttpErrorResponse) {
		this.toastrService.danger(error.message, 'Error');
		return throwError(error.message);
	}
}
