import { Injectable } from '@angular/core';
import { IGoal, IGoalFindInput, IGoalResponse } from '@gauzy/contracts';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom, throwError } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { API_PREFIX } from '@gauzy/ui-core/common';
import { ToastrService } from '../notification';

@Injectable({
	providedIn: 'root'
})
export class GoalService {
	private readonly API_URL = `${API_PREFIX}/goals`;

	constructor(private readonly _http: HttpClient, private readonly toastrService: ToastrService) {}

	createGoal(goal): Promise<IGoal> {
		return firstValueFrom(
			this._http.post<IGoal>(`${this.API_URL}`, goal).pipe(catchError((error) => this.errorHandler(error)))
		);
	}

	/**
	 * Updates an objective. Any of its fields may be sent, but `name` always: `PUT /goals/:id` validates the body
	 * against the objective's DTO, which requires it.
	 */
	update(id: string, goal: Partial<IGoal> & Pick<IGoal, 'name'>): Promise<IGoal> {
		return firstValueFrom(this._http.put<IGoal>(`${this.API_URL}/${id}`, goal));
	}

	getAllGoals(relations?: string[], findInput?: IGoalFindInput): Promise<IGoalResponse> {
		const data = JSON.stringify({ relations, findInput });
		return firstValueFrom(
			this._http
				.get<IGoalResponse>(`${this.API_URL}`, {
					params: { data }
				})
				.pipe(catchError((error) => this.errorHandler(error)))
		);
	}

	delete(id: string): Promise<any> {
		return firstValueFrom(this._http.delete(`${this.API_URL}/${id}`));
	}

	errorHandler(error: HttpErrorResponse) {
		this.toastrService.danger(error.message, 'Error');
		return throwError(error.message);
	}
}
