import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { forkJoin, Observable, of } from 'rxjs';
import { catchError, map, shareReplay, tap } from 'rxjs/operators';
import { ID, IPagination, TaskViewFilterField } from '@gauzy/contracts';
import { TranslateService } from '@ngx-translate/core';
import { API_PREFIX } from '@gauzy/ui-core/common';
import { TaskViewsScope, scopeParams, whereParams } from './task-views-api.service';

/** One record a filter or the bulk toolbar can pick: its id, its name, and how it is drawn. */
export interface TaskViewOption {
	id: ID;
	label: string;
	/** The platform's name of a status, priority or size (`in-progress`): what a bulk change sends beside the id. */
	value?: string;
	/** Where a status, priority or size stands in the organization's own order (the columns of a board follow it). */
	order?: number | null;
	color?: string | null;
	imageUrl?: string | null;
	/** A sprint's project and dates, and whether it was marked completed: which sprints a view always shows. */
	projectId?: ID | null;
	startDate?: string | Date | null;
	endDate?: string | Date | null;
	completed?: boolean;
}

/** The records of an organization the editor and the toolbar pick from, by the field that names them. */
export type TaskViewOptions = Record<
	'status' | 'priority' | 'size' | 'labels' | 'assignees' | 'project' | 'team' | 'sprint',
	TaskViewOption[]
>;

export const EMPTY_OPTIONS: TaskViewOptions = {
	status: [],
	priority: [],
	size: [],
	labels: [],
	assignees: [],
	project: [],
	team: [],
	sprint: []
};

/** The option list a filter field picks from (dates pick none). */
export function optionsOfField(options: TaskViewOptions, field: TaskViewFilterField): TaskViewOption[] {
	return (options as Record<string, TaskViewOption[]>)[field] ?? [];
}

/** A status, priority or size name for people (`in-progress` → `in progress`). */
export function humanize(name: string | null | undefined): string {
	return String(name ?? '')
		.replace(/[-_]+/g, ' ')
		.trim();
}

/**
 * The i18n key of a status, priority or size name (`in-progress` of a status → `TASK_VIEWS.NAMES.STATUS.IN_PROGRESS`):
 * the platform's built-in names have words in each language; an organization's own names are shown as they are.
 */
export function nameKey(field: 'status' | 'priority' | 'size', name: string | null | undefined): string | null {
	const key = String(name ?? '')
		.trim()
		.replace(/[^A-Za-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '')
		.toUpperCase();
	return key ? `TASK_VIEWS.NAMES.${field.toUpperCase()}.${key}` : null;
}

type Named = {
	id?: ID;
	name?: string | null;
	value?: string | null;
	order?: number | null;
	color?: string | null;
	imageUrl?: string | null;
	fullName?: string | null;
	projectId?: ID | null;
	startDate?: string | null;
	endDate?: string | null;
	status?: string | null;
	user?: {
		name?: string | null;
		firstName?: string | null;
		lastName?: string | null;
		email?: string | null;
		imageUrl?: string | null;
	} | null;
};

function itemsOf<T>(answer: IPagination<T> | T[] | null | undefined): T[] {
	if (Array.isArray(answer)) return answer;
	return answer?.items ?? [];
}

function byLabel(a: TaskViewOption, b: TaskViewOption): number {
	return a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
}

/** A person's name as the lists show it. */
export function personName(record: Named): string {
	const user = record.user;
	const name =
		record.fullName ||
		user?.name ||
		[user?.firstName, user?.lastName].filter(Boolean).join(' ') ||
		user?.email ||
		'';
	return String(name).trim();
}

/**
 * The organization's statuses, priorities, sizes, labels, people, projects, teams and sprints, read once per
 * organization: what the filter editor offers, what the group headers are named by, and what the bulk toolbar sets.
 * A list that cannot be read is empty (the editor shows the ids it cannot name as unknown) rather than failing the page.
 */
@Injectable({ providedIn: 'root' })
export class TaskViewsOptionsService {
	private readonly http = inject(HttpClient);
	private readonly translate = inject(TranslateService);
	private readonly cache = new Map<string, Observable<TaskViewOptions>>();

	/**
	 * The records of the scope, read once per signed-in user and organization (another user never gets the lists
	 * read for the previous one). A list that could not be read is empty this time and read again next time.
	 */
	options(scope: TaskViewsScope & { userId?: string }): Observable<TaskViewOptions> {
		// The names of statuses, priorities and sizes are in the language in use: another language reads them anew.
		const language = this.translate.getCurrentLang() ?? this.translate.getFallbackLang() ?? '';
		const key = `${scope.userId ?? ''}:${scope.tenantId ?? ''}:${scope.organizationId}:${language}`;
		let cached = this.cache.get(key);
		if (!cached) {
			const failed = { any: false };
			cached = this.load(scope, failed).pipe(
				tap(() => {
					if (failed.any) this.cache.delete(key);
				}),
				shareReplay({ bufferSize: 1, refCount: false })
			);
			this.cache.set(key, cached);
		}
		return cached;
	}

	/** Forgets what was read (after a label or a status was added elsewhere). */
	forget(): void {
		this.cache.clear();
	}

	private load(scope: TaskViewsScope, failed: { any: boolean }): Observable<TaskViewOptions> {
		const get = <T>(url: string, params: HttpParams) =>
			this.http.get<IPagination<T> | T[]>(url, { params }).pipe(
				map((answer) => itemsOf<T>(answer)),
				catchError(() => {
					failed.any = true;
					return of([] as T[]);
				})
			);
		const organization: TaskViewsScope = {
			organizationId: scope.organizationId,
			...(scope.tenantId ? { tenantId: scope.tenantId } : {})
		};
		const flat = scopeParams(organization);
		const nested = whereParams(organization);
		/** A built-in status, priority or size in the language in use; any other name as the platform has it. */
		const wordsOf = (field: 'status' | 'priority' | 'size' | null, record: Named): string => {
			for (const name of field ? [record.value, record.name] : []) {
				const key = nameKey(field!, name);
				const words = key ? this.translate.instant(key) : null;
				if (typeof words === 'string' && words && words !== key) return words;
			}
			return humanize(record.name) || String(record.value ?? '');
		};
		const named = (records: Named[], field: 'status' | 'priority' | 'size' | null = null) =>
			records
				.filter((record) => !!record.id)
				.map((record) => ({
					id: record.id as ID,
					label: wordsOf(field, record),
					...(field ? { value: String(record.value ?? record.name ?? '') } : {}),
					...(field && typeof record.order === 'number' ? { order: record.order } : {}),
					color: record.color ?? null
				}))
				.sort(byLabel);
		return forkJoin({
			status: get<Named>(`${API_PREFIX}/task-statuses`, flat),
			priority: get<Named>(`${API_PREFIX}/task-priorities`, flat),
			size: get<Named>(`${API_PREFIX}/task-sizes`, flat),
			labels: get<Named>(`${API_PREFIX}/tags/level`, flat),
			assignees: get<Named>(`${API_PREFIX}/employee`, nested.append('relations[]', 'user')),
			project: get<Named>(`${API_PREFIX}/organization-projects`, nested),
			team: get<Named>(`${API_PREFIX}/organization-team`, nested),
			sprint: get<Named>(
				`${API_PREFIX}/organization-sprint`,
				new HttpParams().set('data', JSON.stringify({ findInput: organization }))
			)
		}).pipe(
			map((lists) => ({
				status: named(lists.status, 'status'),
				priority: named(lists.priority, 'priority'),
				size: named(lists.size, 'size'),
				labels: named(lists.labels),
				assignees: lists.assignees
					.filter((record) => !!record.id)
					.map((record) => ({
						id: record.id as ID,
						label: personName(record) || String(record.id),
						imageUrl: record.user?.imageUrl ?? null
					}))
					.sort(byLabel),
				project: lists.project
					.filter((record) => !!record.id)
					.map((record) => ({
						id: record.id as ID,
						label: String(record.name ?? ''),
						imageUrl: record.imageUrl ?? null
					}))
					.sort(byLabel),
				team: lists.team
					.filter((record) => !!record.id)
					.map((record) => ({ id: record.id as ID, label: String(record.name ?? '') }))
					.sort(byLabel),
				sprint: lists.sprint
					.filter((record) => !!record.id)
					.map((record) => ({
						id: record.id as ID,
						label: String(record.name ?? ''),
						projectId: record.projectId ?? null,
						startDate: record.startDate ?? null,
						endDate: record.endDate ?? null,
						completed: record.status === 'completed'
					}))
					.sort(byLabel)
			}))
		);
	}
}
