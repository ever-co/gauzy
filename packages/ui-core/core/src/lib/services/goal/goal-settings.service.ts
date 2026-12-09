import { Injectable } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import {
	IBasePerTenantAndOrganizationEntityModel,
	ID,
	IGoalTimeFrame,
	IKPI,
	ISettingFindInput,
	IGoalGeneralSetting,
	IGoalTimeFrameFindInput,
	IGoalTimeFrameResponse,
	IKpiResponse,
	IGeneralSettingResponse
} from '@gauzy/contracts';
import { throwError } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { firstValueFrom } from 'rxjs';
import { API_PREFIX } from '@gauzy/ui-core/common';
import { ToastrService } from '../notification';
import { findArchivedRecords } from './archived-records';

@Injectable({
	providedIn: 'root'
})
export class GoalSettingsService {
	private readonly TIME_FRAME_URL = `${API_PREFIX}/goal-time-frame`;
	private readonly KPI_URL = `${API_PREFIX}/goal-kpi`;
	private readonly GENERAL_SETTINGS_URL = `${API_PREFIX}/goal-general-setting`;

	constructor(private _http: HttpClient, private toastrService: ToastrService) {}

	// Goal Time Frame
	createTimeFrame(timeFrame): Promise<IGoalTimeFrame> {
		return firstValueFrom(this._http.post<IGoalTimeFrame>(`${this.TIME_FRAME_URL}`, timeFrame));
	}

	getAllTimeFrames(findInput: IGoalTimeFrameFindInput): Promise<IGoalTimeFrameResponse> {
		const data = JSON.stringify({ findInput });
		return firstValueFrom(
			this._http
				.get<IGoalTimeFrameResponse>(`${this.TIME_FRAME_URL}`, {
					params: { data }
				})
				.pipe(catchError((error) => this.errorHandler(error)))
		);
	}

	deleteTimeFrame(id: string): Promise<any> {
		return firstValueFrom(this._http.delete(`${this.TIME_FRAME_URL}/${id}`));
	}

	updateTimeFrame(id: string, goalTimeFrame: IGoalTimeFrame): Promise<IGoalTimeFrame> {
		return firstValueFrom(this._http.put<IGoalTimeFrame>(`${this.TIME_FRAME_URL}/${id}`, goalTimeFrame));
	}

	// KPI
	createKPI(kpi): Promise<IKPI> {
		return firstValueFrom(this._http.post<IKPI>(`${this.KPI_URL}`, kpi));
	}

	getAllKPI(findInput?: ISettingFindInput): Promise<IKpiResponse> {
		const data = JSON.stringify({ findInput });
		return firstValueFrom(
			this._http
				.get<IKpiResponse>(`${this.KPI_URL}`, {
					params: { data }
				})
				.pipe(catchError((error) => this.errorHandler(error)))
		);
	}

	deleteKPI(id: string): Promise<any> {
		return firstValueFrom(this._http.delete(`${this.KPI_URL}/${id}`));
	}

	updateKPI(id: string, kpiData: IKPI): Promise<IKPI> {
		return firstValueFrom(this._http.put<IKPI>(`${this.KPI_URL}/${id}`, kpiData));
	}

	/** Archives a KPI: it leaves the lists until {@link restoreKPI} brings it back. */
	archiveKPI(id: ID): Promise<IKPI> {
		return firstValueFrom(this._http.delete<IKPI>(`${this.KPI_URL}/${id}/soft`));
	}

	restoreKPI(id: ID): Promise<IKPI> {
		return firstValueFrom(this._http.put<IKPI>(`${this.KPI_URL}/${id}/recover`, {}));
	}

	getArchivedKPIs(scope: IBasePerTenantAndOrganizationEntityModel): Promise<IKPI[]> {
		return findArchivedRecords<IKPI>(this._http, this.KPI_URL, scope, ['lead']);
	}

	// General Goal Settings
	createGeneralSettings(generalSettingData: Partial<IGoalGeneralSetting>): Promise<IGoalGeneralSetting> {
		return firstValueFrom(
			this._http.post<IGoalGeneralSetting>(`${this.GENERAL_SETTINGS_URL}`, generalSettingData)
		);
	}

	getAllGeneralSettings(findInput?: ISettingFindInput): Promise<IGeneralSettingResponse> {
		const data = JSON.stringify({ findInput });
		return firstValueFrom(
			this._http
				.get<IGeneralSettingResponse>(`${this.GENERAL_SETTINGS_URL}`, {
					params: { data }
				})
				.pipe(catchError((error) => this.errorHandler(error)))
		);
	}

	updateGeneralSettings(id: string, generalSettingData: IGoalGeneralSetting): Promise<IGoalGeneralSetting> {
		return firstValueFrom(
			this._http.put<IGoalGeneralSetting>(`${this.GENERAL_SETTINGS_URL}/${id}`, generalSettingData)
		);
	}

	errorHandler(error: HttpErrorResponse) {
		this.toastrService.danger(error.message, 'Error');
		return throwError(error.message);
	}
}
