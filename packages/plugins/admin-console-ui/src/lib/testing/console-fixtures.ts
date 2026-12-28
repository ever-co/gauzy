import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpErrorResponse } from '@angular/common/http';
import { Type } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { NbOverlayContainerAdapter } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject } from 'rxjs';
import {
	AdminJobRunRequestStatus,
	AdminProcessKind,
	DeadLetterStatus,
	IRolePermission,
	JobExecutionStatus,
	JobTrigger,
	PermissionsEnum
} from '@gauzy/contracts';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import { AdminConsolePermission } from '../admin-console-ui.constants';
import {
	IConsoleBulkResult,
	IConsoleDeadLetter,
	IConsoleJob,
	IConsoleJobRun,
	IConsoleJobSummary,
	IConsoleQueues,
	IConsoleRunRequest,
	IConsoleWorker
} from '../models/admin-console.model';
import { AdminConsoleAccessService } from '../services/admin-console-access.service';
import { AdminConsoleApiService } from '../services/admin-console-api.service';

/** What the specs of the pages share: the API's answers, a person's permissions, and the app's English texts. */

const LOCALES = join(__dirname, '../../../../../ui-core/i18n/assets/i18n');

/** The app's own texts of one language, so a spec reads what a person reads. */
export function appTexts(language: string): Record<string, unknown> {
	return JSON.parse(readFileSync(join(LOCALES, `${language}.json`), 'utf8'));
}

export const OPERATOR_ID = 'user-operator';

export const ALL_CONSOLE_PERMISSIONS: PermissionsEnum[] = Object.values(AdminConsolePermission);

export function storeWith(permissions: PermissionsEnum[], isFeatureOn = true) {
	const rows = permissions.map((permission) => ({ permission, enabled: true }) as unknown as IRolePermission);
	return {
		user$: new BehaviorSubject({ id: OPERATOR_ID }),
		userRolePermissions$: new BehaviorSubject(rows),
		hasPermission: (permission: PermissionsEnum) => permissions.includes(permission),
		hasAnyPermission: (...asked: PermissionsEnum[]) => asked.some((one) => permissions.includes(one)),
		hasFeatureEnabled: () => isFeatureOn
	};
}

/** The error the API answers with: its envelope with a code, or a plain one without. */
export function apiError(status: number, code?: string, message = 'The API said no.'): HttpErrorResponse {
	return new HttpErrorResponse({ status, error: { statusCode: status, message, ...(code ? { code } : {}) } });
}

export interface IPageSetup {
	api: object;
	toastr?: object;
	permissions?: PermissionsEnum[];
	store?: object;
	providers?: unknown[];
}

/** A page of the console as it stands in the app: English texts, the person's permissions, and the API mocked. */
export function renderPage<T>(page: Type<T>, setup: IPageSetup) {
	TestBed.configureTestingModule({
		imports: [page],
		providers: [
			provideRouter([]),
			AdminConsoleAccessService,
			{ provide: AdminConsoleApiService, useValue: setup.api },
			{ provide: ToastrService, useValue: setup.toastr ?? {} },
			{ provide: Store, useValue: setup.store ?? storeWith(setup.permissions ?? ALL_CONSOLE_PERMISSIONS) },
			...((setup.providers ?? []) as [])
		]
	});
	speakEnglish();
	provideOverlayHost();
	const fixture = TestBed.createComponent(page);
	fixture.detectChanges();
	return pageOf(fixture);
}

/** Where the dialogs are drawn: in the app the `nb-layout` around every page. */
function provideOverlayHost(): void {
	document.querySelector('#overlay-host')?.remove();
	const host = document.createElement('div');
	host.id = 'overlay-host';
	document.body.appendChild(host);
	TestBed.inject(NbOverlayContainerAdapter).setContainer(host);
}

export function speakEnglish(): void {
	const translate = TestBed.inject(TranslateService);
	translate.setTranslation('en', appTexts('en') as Parameters<TranslateService['setTranslation']>[1]);
	translate.use('en');
}

export function pageOf<T>(fixture: ComponentFixture<T>) {
	const el: HTMLElement = fixture.nativeElement;
	const find = (test: string) => el.querySelector<HTMLElement>(`[data-test="${test}"]`);
	return {
		fixture,
		el,
		find,
		text: (test: string) => textOf(find(test)),
		click: (test: string) => {
			find(test)?.click();
			fixture.detectChanges();
		}
	};
}

/** The text piece by piece, a space between each: `textContent` runs the cells of a table together. */
export function textOf(element: Element | null): string {
	if (!element) return '';
	const pieces: string[] = [];
	const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
	while (texts.nextNode()) {
		const piece = (texts.currentNode.nodeValue ?? '').replace(/\s+/g, ' ').trim();
		if (piece) pieces.push(piece);
	}
	return pieces.join(' ');
}

/** The open dialog, which is drawn over the page and not inside it. */
export function openDialog() {
	const dialog = document.querySelector<HTMLElement>('[data-test="action-dialog"]');
	const find = (test: string) => dialog?.querySelector<HTMLElement>(`[data-test="${test}"]`) ?? null;
	return {
		dialog,
		find,
		text: () => textOf(dialog),
		type: (reason: string) => {
			const field = find('reason') as HTMLTextAreaElement;
			field.value = reason;
			field.dispatchEvent(new Event('input'));
		},
		click: (test: string) => find(test)?.click()
	};
}

// ------------------------------------------------------------------ the API's answers

export const JOB_ID = 'gauzy:invoice-reminders';

export function job(
	overrides: Partial<Omit<IConsoleJob, 'summary'>> & { summary?: Partial<IConsoleJobSummary> | null } = {}
): IConsoleJob {
	const jobId = overrides.jobId ?? JOB_ID;
	return {
		jobId,
		control: { jobId, paused: false, version: 3, ...overrides.control },
		pendingRunRequest: overrides.pendingRunRequest ?? null,
		summary:
			overrides.summary === null
				? null
				: {
						jobId,
						jobName: 'Invoice reminders',
						ownerPlugin: 'invoices',
						scheduleDeclared: '0 6 * * *',
						lastRunAt: '2026-12-20T06:00:00.000Z',
						lastStatus: JobExecutionStatus.SUCCEEDED,
						lastDurationMs: 12_400,
						nextRunAt: '2026-12-21T06:00:00.000Z',
						runs14d: 14,
						failures14d: 0,
						consecutiveFailures: 0,
						...overrides.summary
					}
	};
}

export const runRequest: IConsoleRunRequest = {
	id: 'request-1',
	jobId: JOB_ID,
	status: AdminJobRunRequestStatus.PENDING,
	requestedById: OPERATOR_ID
};

export function run(overrides: Partial<IConsoleJobRun> = {}): IConsoleJobRun {
	return {
		id: 'run-1',
		jobId: JOB_ID,
		trigger: JobTrigger.SCHEDULED,
		status: JobExecutionStatus.SUCCEEDED,
		attemptCount: 1,
		startedAt: '2026-12-20T06:00:00.000Z',
		finishedAt: '2026-12-20T06:00:12.400Z',
		durationMs: 12_400,
		nodeId: 'api-1',
		lastError: null,
		metadata: null,
		requestedById: null,
		...overrides
	};
}

export function worker(overrides: Partial<IConsoleWorker> = {}): IConsoleWorker {
	return {
		nodeId: 'worker-1',
		processKind: AdminProcessKind.WORKER,
		release: '122.1.0',
		startedAt: '2026-12-20T05:00:00.000Z',
		lastSeenAt: new Date(Date.now() - 20_000).toISOString(),
		lost: false,
		jobs: [{ jobId: JOB_ID, jobName: 'Invoice reminders', enabled: true, running: false }],
		queues: ['mail'],
		...overrides
	};
}

export function queues(overrides: Partial<IConsoleQueues> = {}): IConsoleQueues {
	return {
		mode: 'QUEUED',
		readAt: '2026-12-20T06:00:00.000Z',
		queues: [
			{
				name: 'mail',
				servedBy: ['worker-1'],
				state: 'COUNTED',
				counts: {
					waiting: 1_204,
					active: 2,
					delayed: 0,
					completed: 998,
					failed: 3,
					oldestWaitingMs: 125_000,
					perMinute: null
				}
			}
		],
		backlog: {
			outbox: {
				pending: 7,
				failing: 1,
				oldestAt: '2026-12-20T05:30:00.000Z',
				consumers: [
					{ consumerKey: 'search-index', pending: 7, failing: 1, oldestAt: '2026-12-20T05:30:00.000Z' }
				]
			},
			webhooks: { pending: 0, failing: 0, oldestAt: null, endpoints: [] }
		},
		...overrides
	};
}

export function letter(id: string, overrides: Partial<IConsoleDeadLetter> = {}): IConsoleDeadLetter {
	return {
		id,
		tenantId: 'tenant-1',
		organizationId: null,
		queueName: 'mail',
		jobId: `queue-job-${id}`,
		jobName: `send-${id}`,
		status: DeadLetterStatus.NEW,
		attemptCount: 5,
		failedAt: '2026-12-20T06:00:00.000Z',
		lastError: 'SMTP server refused the message',
		payloadSize: 1_432,
		replayedAt: null,
		replayedByUserId: null,
		discardedAt: null,
		discardedReason: null,
		discardedByUserId: null,
		...overrides
	};
}

export function bulkResult(overrides: Partial<IConsoleBulkResult> = {}): IConsoleBulkResult {
	return { total: 1, succeededCount: 1, failedCount: 0, failed: [], ...overrides };
}
