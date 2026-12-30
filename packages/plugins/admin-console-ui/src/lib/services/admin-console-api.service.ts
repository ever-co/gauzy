import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { ID } from '@gauzy/contracts';
import { API_PREFIX } from '@gauzy/ui-core/common';
import {
	IConsoleBulkResult,
	IConsoleDeadLetter,
	IConsoleDeadLetterDetail,
	IConsoleDeadLettersQuery,
	IConsoleJob,
	IConsoleJobControl,
	IConsoleJobControlChange,
	IConsoleJobRun,
	IConsoleJobRunsQuery,
	IConsoleQueues,
	IConsoleRunRequest,
	IConsoleWorker,
	IPage
} from '../models/admin-console.model';

const ADMIN = `${API_PREFIX}/admin`;

/** The stated values of a query as request parameters: a filter left empty is not sent. */
function paramsOf(query: object): HttpParams {
	let params = new HttpParams();
	for (const [name, value] of Object.entries(query)) {
		if (value === null || value === undefined || value === '') continue;
		params = params.set(name, value instanceof Date ? value.toISOString() : String(value));
	}
	return params;
}

/**
 * The administration console routes of the API (`@gauzy/plugin-admin-console`, `/api/admin`).
 *
 * All of these are installation routes: the API answers 404 while `FEATURE_ADMIN_CONSOLE` is off for the tenant, and
 * 403 without the permission or to anyone but the operator of the installation.
 */
@Injectable({ providedIn: 'root' })
export class AdminConsoleApiService {
	private readonly http = inject(HttpClient);

	/** Every job of the installation with its summary, its control and the run asked for. */
	jobs(): Observable<IConsoleJob[]> {
		return this.http.get<IConsoleJob[]>(`${ADMIN}/jobs`);
	}

	job(jobId: string): Observable<IConsoleJob> {
		return this.http.get<IConsoleJob>(this.jobUrl(jobId));
	}

	/** A page of the job's attempts, newest first. */
	jobRuns(jobId: string, query: IConsoleJobRunsQuery): Observable<IPage<IConsoleJobRun>> {
		return this.http.get<IPage<IConsoleJobRun>>(`${this.jobUrl(jobId)}/runs`, { params: paramsOf(query) });
	}

	/** Pauses or resumes a job; refused with 409 when its control changed since the stated version. */
	changeJobControl(jobId: string, change: IConsoleJobControlChange): Observable<IConsoleJobControl> {
		return this.http.put<IConsoleJobControl>(`${this.jobUrl(jobId)}/control`, change);
	}

	/** Asks for a run now; refused with 409 while a run of the job is live or already asked for. */
	runJob(jobId: string): Observable<IConsoleRunRequest> {
		return this.http.post<IConsoleRunRequest>(`${this.jobUrl(jobId)}/run`, {});
	}

	workers(): Observable<IConsoleWorker[]> {
		return this.http.get<IConsoleWorker[]>(`${ADMIN}/workers`);
	}

	queues(): Observable<IConsoleQueues> {
		return this.http.get<IConsoleQueues>(`${ADMIN}/queues`);
	}

	/** A page of the failed jobs, newest failure first, without their payloads. */
	deadLetters(query: IConsoleDeadLettersQuery): Observable<IPage<IConsoleDeadLetter>> {
		return this.http.get<IPage<IConsoleDeadLetter>>(`${ADMIN}/dead-letters`, { params: paramsOf(query) });
	}

	deadLetter(id: ID): Observable<IConsoleDeadLetterDetail> {
		return this.http.get<IConsoleDeadLetterDetail>(`${ADMIN}/dead-letters/${encodeURIComponent(id)}`);
	}

	/** Puts each letter back on its queue, once. */
	replayDeadLetters(ids: ID[]): Observable<IConsoleBulkResult> {
		return this.http.post<IConsoleBulkResult>(`${ADMIN}/dead-letters/replay`, { ids });
	}

	/** Gives up on each letter and keeps the reason with it. */
	discardDeadLetters(ids: ID[], reason: string): Observable<IConsoleBulkResult> {
		return this.http.post<IConsoleBulkResult>(`${ADMIN}/dead-letters/discard`, { ids, reason });
	}

	private jobUrl(jobId: string): string {
		return `${ADMIN}/jobs/${encodeURIComponent(jobId)}`;
	}
}
