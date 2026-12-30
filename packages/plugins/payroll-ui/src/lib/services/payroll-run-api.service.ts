import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import {
	ID,
	IPagination,
	IPayrollItem,
	IPayrollRun,
	IPayrollStatistics,
	IPayrollSummary,
	PayrollFrequencyEnum,
	PayrollRunStatusEnum
} from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import { PAYROLL_PAGE_SIZE } from '../payroll-ui.constants';
import { PayrollRunStep } from '../payroll-ui.helpers';
import { PayrollLineInput, PayrollRunDetails } from '../payroll-ui.types';

/** What the list of runs is narrowed to. Both days bound the first day of a run's period (`YYYY-MM-DD`). */
export interface PayrollRunFilter {
	status: PayrollRunStatusEnum | null;
	frequency: PayrollFrequencyEnum | null;
	periodStart: string;
	periodEnd: string;
}

/**
 * The payroll run register of the API (`/payroll-run`), as it is: these pages add no route to it and send it nothing
 * another caller could not. Every call names the organization, which the API checks against the caller.
 */
@Injectable({ providedIn: 'root' })
export class PayrollRunApiService {
	private readonly http = inject(HttpClient);
	private readonly url = `${API_PREFIX}/payroll-run`;

	/** One page of runs, the newest period first. Pages count from 1. */
	runs(organizationId: ID, filter: PayrollRunFilter, page: number): Observable<IPagination<IPayrollRun>> {
		const narrowed = Object.fromEntries(Object.entries(filter).filter(([, value]) => !!value));
		return this.http.get<IPagination<IPayrollRun>>(this.url, {
			params: toParams({ organizationId, ...narrowed, page, limit: PAYROLL_PAGE_SIZE })
		});
	}

	/** One run with its lines. */
	run(organizationId: ID, id: ID): Observable<IPayrollRun> {
		return this.http.get<IPayrollRun>(`${this.url}/${id}`, { params: { organizationId } });
	}

	/** What each employee earns, is deducted and takes home in a run. */
	summary(organizationId: ID, id: ID): Observable<IPayrollSummary[]> {
		return this.http.get<IPayrollSummary[]>(`${this.url}/${id}/summary`, { params: { organizationId } });
	}

	/** The totals of the paid runs, one entry per currency. */
	statistics(organizationId: ID): Observable<IPayrollStatistics[]> {
		return this.http.get<IPayrollStatistics[]>(`${this.url}/statistics`, { params: { organizationId } });
	}

	createRun(organizationId: ID, details: PayrollRunDetails): Observable<IPayrollRun> {
		const { notes, ...rest } = details;
		return this.http.post<IPayrollRun>(this.url, { organizationId, ...rest, ...(notes ? { notes } : {}) });
	}

	updateRun(organizationId: ID, id: ID, details: PayrollRunDetails): Observable<IPayrollRun> {
		return this.http.put<IPayrollRun>(`${this.url}/${id}`, details, { params: { organizationId } });
	}

	/** Moves a run on: to approval, approved, paid or canceled. */
	stepRun(organizationId: ID, id: ID, step: PayrollRunStep): Observable<IPayrollRun> {
		return this.http.put<IPayrollRun>(`${this.url}/${id}/${step}`, {}, { params: { organizationId } });
	}

	addLine(organizationId: ID, runId: ID, line: PayrollLineInput): Observable<IPayrollItem> {
		return this.http.post<IPayrollItem>(`${this.url}/${runId}/items`, { organizationId, ...line });
	}

	updateLine(organizationId: ID, runId: ID, lineId: ID, line: PayrollLineInput): Observable<IPayrollItem> {
		return this.http.put<IPayrollItem>(`${this.url}/${runId}/items/${lineId}`, { organizationId, ...line });
	}

	removeLine(organizationId: ID, runId: ID, lineId: ID): Observable<unknown> {
		return this.http.delete(`${this.url}/${runId}/items/${lineId}`, { params: { organizationId } });
	}
}
