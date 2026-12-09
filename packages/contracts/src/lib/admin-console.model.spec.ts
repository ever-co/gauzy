import {
	ADMIN_CONSOLE_EVENT_NAMES,
	AdminBackupKind,
	AdminBackupStatus,
	AdminBackupTrigger,
	AdminChecklistProgressSource,
	AdminChecklistStepKind,
	AdminConsoleEventName,
	AdminErrorKind,
	AdminErrorStatus,
	AdminHealthSignal,
	AdminHealthStatus,
	AdminHomeTileKind,
	AdminJobRunRequestStatus,
	AdminNavigationLayer,
	AdminProcessKind,
	AdminRestoreMode,
	AdminSetupStepStatus,
	AdminSetupWizardStatus,
	AdminTranslationChange,
	IAdminBackup,
	IAdminBackupPolicy,
	IAdminChecklist,
	IAdminChecklistContribution,
	IAdminChecklistProgress,
	IAdminConfigAreaContribution,
	IAdminConsoleEventPayloads,
	IAdminCountContribution,
	IAdminErrorGroup,
	IAdminErrorOccurrence,
	IAdminJobControl,
	IAdminJobHint,
	IAdminJobRunRequest,
	IAdminJobSummary,
	IAdminNavigationLayout,
	IAdminReferenceSeedContribution,
	IAdminSetupState,
	IAdminSetupStepContribution,
	IAdminTelemetryChoices,
	IAdminTranslatableField,
	IAdminWorkerHeartbeat
} from './admin-console.model';
import { JobExecutionStatus } from './job-execution.model';
import { RecurrenceFrequency } from './recurrence.model';

const TENANT_ID = '6b8e1f40-0000-4000-8000-000000000001';
const ORGANIZATION_ID = '6b8e1f40-0000-4000-8000-000000000002';
const USER_ID = '6b8e1f40-0000-4000-8000-000000000003';
const AT = new Date('2026-11-24T09:00:00.000Z');

/** One payload per console event: a name without a payload, or a payload of the wrong shape, does not compile. */
const SAMPLE_EVENTS: { [Name in AdminConsoleEventName]: IAdminConsoleEventPayloads[Name] } = {
	'admin.job.failed': {
		jobId: 'invoice-reminders',
		jobName: 'Invoice reminders',
		executionId: 'e1',
		consecutiveFailures: 3,
		lastError: 'SMTP refused the connection'
	},
	'admin.job.recovered': {
		jobId: 'invoice-reminders',
		jobName: 'Invoice reminders',
		executionId: 'e2',
		failuresBefore: 3
	},
	'admin.alert.opened': {
		alertId: 'a1',
		thresholdId: 't1',
		signal: AdminHealthSignal.OUTBOX_BACKLOG,
		severity: AdminHealthStatus.WARN,
		value: 5400,
		openedAt: AT
	},
	'admin.alert.closed': {
		alertId: 'a1',
		thresholdId: 't1',
		signal: AdminHealthSignal.OUTBOX_BACKLOG,
		severity: AdminHealthStatus.WARN,
		value: 120,
		openedAt: AT,
		closedAt: '2026-11-24T09:40:00.000Z'
	},
	'admin.error_group.new': {
		groupId: 'g1',
		fingerprint: 'a'.repeat(64),
		kind: AdminErrorKind.HTTP,
		errorType: 'TypeError',
		message: 'Cannot read properties of undefined',
		release: '111.52.0'
	},
	'admin.error_group.reopened': {
		groupId: 'g1',
		fingerprint: 'a'.repeat(64),
		kind: AdminErrorKind.HTTP,
		errorType: 'TypeError',
		message: 'Cannot read properties of undefined',
		release: '111.53.0'
	},
	'admin.backup.finished': {
		backupId: 'b1',
		kind: AdminBackupKind.TENANT,
		trigger: AdminBackupTrigger.SCHEDULED,
		status: AdminBackupStatus.VERIFIED,
		sizeBytes: 1048576
	},
	'admin.backup.failed': {
		backupId: 'b2',
		kind: AdminBackupKind.TENANT,
		trigger: AdminBackupTrigger.MANUAL,
		status: AdminBackupStatus.FAILED,
		error: 'The backup target is not reachable'
	},
	'admin.restore.finished': {
		restoreId: 'r1',
		backupId: 'b1',
		mode: AdminRestoreMode.NEW_TENANT,
		targetTenantId: TENANT_ID
	},
	'admin.restore.failed': {
		restoreId: 'r2',
		backupId: 'b1',
		mode: AdminRestoreMode.SAME_TENANT,
		targetTenantId: TENANT_ID,
		error: 'Manifest mismatch on invoice'
	},
	'admin.drill.finished': {
		drillId: 'd1',
		backupId: 'b1',
		durationMs: 360000,
		recordsRestored: 412331,
		complete: true
	},
	'admin.setup.completed': { setupStateId: 's1', completedAt: AT },
	'admin.checklist.completed': { checklistId: 'c1', checklistKey: 'time-tracking.get-started', userId: USER_ID },
	'admin.translation.changed': { language: 'de', keys: ['MENU.CLIENTS'], change: AdminTranslationChange.SAVED }
};

describe('admin console contracts', () => {
	it('gives every console event one payload, named <aggregate>.<action> under admin', () => {
		const names = Object.values(ADMIN_CONSOLE_EVENT_NAMES);

		expect(Object.keys(SAMPLE_EVENTS).sort()).toEqual([...names].sort());
		for (const name of names) {
			expect(name).toMatch(/^admin\.[a-z_]+\.[a-z_]+$/);
		}
	});

	it('types the rows of the jobs and errors tables', () => {
		const summary: IAdminJobSummary = {
			jobId: 'outbox-dispatch',
			jobName: 'Outbox dispatch',
			ownerPlugin: 'core',
			scheduleDeclared: 'every:5000',
			lastRunAt: AT,
			lastStatus: JobExecutionStatus.SUCCEEDED,
			lastDurationMs: 42,
			runs14d: 241920,
			failures14d: 0,
			consecutiveFailures: 0
		};
		const control: IAdminJobControl = {
			jobId: 'invoice-reminders',
			paused: true,
			reason: 'SMTP maintenance',
			changedById: USER_ID,
			version: 2
		};
		const request: IAdminJobRunRequest = {
			jobId: 'outbox-dispatch',
			requestedById: USER_ID,
			status: AdminJobRunRequestStatus.PENDING,
			idempotencyKey: 'run-outbox-dispatch-1'
		};
		const heartbeat: IAdminWorkerHeartbeat = {
			nodeId: 'worker-7f9c',
			processKind: AdminProcessKind.WORKER,
			release: '111.52.0',
			startedAt: AT,
			lastSeenAt: AT,
			jobs: [
				{
					jobId: 'outbox-dispatch',
					jobName: 'Outbox dispatch',
					schedule: 'every:5000',
					queueName: null,
					enabled: true,
					running: false
				}
			],
			queues: [
				{
					name: 'inbox-delivery',
					waiting: 3,
					active: 1,
					delayed: 0,
					completed: 900,
					failed: 2,
					oldestWaitingMs: 1200,
					perMinute: 14
				}
			],
			plugins: [{ name: '@gauzy/plugin-inbox', version: '0.1.0', source: 'bundled', enabled: true }]
		};
		const group: IAdminErrorGroup = {
			fingerprint: 'b'.repeat(64),
			kind: AdminErrorKind.HTTP,
			errorType: 'QueryFailedError',
			message: 'relation "invoice" does not exist',
			routeOrJob: 'GET /api/invoices',
			status: AdminErrorStatus.NEW,
			firstSeenAt: AT,
			lastSeenAt: AT,
			count: 37,
			tenantsAffected: 2,
			releases: ['111.52.0']
		};
		const occurrence: IAdminErrorOccurrence = {
			groupId: 'g1',
			occurredAt: AT,
			traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
			tenantId: TENANT_ID,
			organizationId: ORGANIZATION_ID,
			userId: USER_ID,
			httpStatus: 500,
			method: 'GET',
			path: '/api/invoices',
			release: '111.52.0',
			stack: 'QueryFailedError: relation "invoice" does not exist'
		};

		expect([summary, control, request, heartbeat, group, occurrence].every(Boolean)).toBe(true);
		expect(Object.values(AdminJobRunRequestStatus)).toEqual(['PENDING', 'TAKEN', 'DONE', 'REFUSED']);
		expect(Object.values(AdminErrorStatus)).toEqual(['NEW', 'SEEN', 'RESOLVED', 'IGNORED']);
		expect(Object.values(AdminErrorKind)).toEqual(['HTTP', 'JOB', 'DELIVERY']);
		expect(Object.values(AdminProcessKind)).toEqual(['API', 'WORKER']);
	});

	it('types the tenant rows and settings the console keeps', () => {
		const policy: IAdminBackupPolicy = {
			schedule: { frequency: RecurrenceFrequency.DAILY, time: '02:00' },
			copies: 7,
			target: '',
			encrypt: true,
			includeFiles: true
		};
		const telemetry: IAdminTelemetryChoices = { shareUsage: true, sharePersona: false };
		const backup: IAdminBackup = {
			tenantId: TENANT_ID,
			kind: AdminBackupKind.TENANT,
			trigger: AdminBackupTrigger.SCHEDULED,
			status: AdminBackupStatus.VERIFIED,
			startedAt: AT,
			manifest: {
				entries: [{ recordType: 'invoice', count: 12, checksum: 'c'.repeat(64) }],
				files: [
					{
						recordType: 'image_asset',
						recordId: 'i1',
						provider: 'S3',
						key: 'acme/logo.png',
						sizeBytes: 2048,
						checksum: 'd'.repeat(64)
					}
				],
				fileCount: 1,
				fileBytes: 2048
			},
			includesFiles: true,
			pinned: false
		};
		const setup: IAdminSetupState = {
			tenantId: TENANT_ID,
			wizardStatus: AdminSetupWizardStatus.OPEN,
			steps: [
				{ key: 'core.language', status: AdminSetupStepStatus.DONE, appliedAt: AT },
				{ key: 'core.team', status: AdminSetupStepStatus.SKIPPED }
			],
			persona: {
				industry: 'consulting',
				size: '11-50',
				earnsBy: ['hourly'],
				firstGoals: ['track time', 'invoice']
			},
			version: 3
		};
		const checklist: IAdminChecklist = {
			tenantId: TENANT_ID,
			key: 'time-tracking.get-started',
			title: 'Get started',
			steps: [
				{
					key: 'start-timer',
					kind: AdminChecklistStepKind.CREATE_RECORD,
					target: 'time_log',
					title: 'Start the timer',
					order: 1,
					completedBy: 'time_log.created'
				}
			],
			isCustom: false,
			enabled: true
		};
		const sharedProgress: IAdminChecklistProgress = {
			tenantId: TENANT_ID,
			checklistId: 'c1',
			userId: null,
			userKey: '*',
			stepKey: 'invite-team',
			doneAt: AT,
			source: AdminChecklistProgressSource.EVENT
		};
		const layout: IAdminNavigationLayout = {
			tenantId: TENANT_ID,
			layer: AdminNavigationLayer.ROLE,
			subjectId: 'role-accountant',
			menu: { entries: [{ key: 'accounting', order: 1, label: 'Books' }] },
			home: {
				tiles: [
					{
						key: 'drafts',
						kind: AdminHomeTileKind.LIST,
						title: 'Draft invoices',
						target: 'invoices',
						order: 1,
						showCount: true
					}
				]
			},
			landingRoute: '/pages/accounting',
			appLinks: [{ title: 'Acme wiki', url: 'https://wiki.example.com', newWindow: true }],
			version: 1
		};

		expect([policy, telemetry, backup, setup, checklist, sharedProgress, layout].every(Boolean)).toBe(true);
	});

	it('lets a plugin declare each contribution shape', async () => {
		const scope = { tenantId: TENANT_ID, organizationId: ORGANIZATION_ID };
		const step: IAdminSetupStepContribution = {
			key: 'invoicing.numbering',
			title: 'ADMIN_CONSOLE.SETUP.INVOICE_NUMBERING',
			order: 40,
			featureCode: 'FEATURE_INVOICE',
			isComplete: async () => true
		};
		const checklist: IAdminChecklistContribution = {
			key: 'invoicing.first-invoice',
			title: 'Send your first invoice',
			roles: ['ADMIN'],
			steps: [
				{
					key: 'create-invoice',
					kind: AdminChecklistStepKind.CREATE_RECORD,
					target: 'invoice',
					title: 'Create an invoice',
					order: 1
				}
			]
		};
		const seed: IAdminReferenceSeedContribution = {
			key: 'tasks.statuses',
			preview: async () => ({ key: 'tasks.statuses', records: { task_status: 2 } }),
			seed: async () => ({ key: 'tasks.statuses', records: { task_status: 2 } })
		};
		const count: IAdminCountContribution = {
			key: 'tasks.assigned-to-me',
			menuKey: 'tasks',
			refreshOn: ['task.updated'],
			count: async () => 4
		};
		const area: IAdminConfigAreaContribution = {
			key: 'custom-fields.fields',
			title: 'Custom fields',
			capture: async () => [{ key: 'invoice.poNumber', value: { type: 'text' } }],
			apply: async (_scope, items) => items.map((item) => ({ key: item.key, applied: true }))
		};
		const hint: IAdminJobHint = {
			jobId: 'subscription-billing',
			ownerPlugin: '@gauzy/plugin-subscription',
			errorPattern: 'payment instrument',
			explanation: 'The customer has no stored payment instrument.'
		};
		const field: IAdminTranslatableField = { entityType: 'task_status', field: 'name' };

		expect(await step.isComplete(scope)).toBe(true);
		expect((await seed.preview(scope)).records).toEqual({ task_status: 2 });
		expect(await count.count({ ...scope, userId: USER_ID })).toBe(4);
		expect(await area.apply(scope, await area.capture(scope))).toEqual([
			{ key: 'invoice.poNumber', applied: true }
		]);
		expect([checklist, hint, field].every(Boolean)).toBe(true);
	});

	it('refuses payloads and rows of the wrong shape at compile time', () => {
		// @ts-expect-error an alert names one of the console's signals
		const unknownSignal: IAdminConsoleEventPayloads['admin.alert.opened']['signal'] = 'NOT_A_SIGNAL';
		// @ts-expect-error a run request holds one of its four statuses
		const unknownStatus: IAdminJobRunRequest['status'] = 'QUEUED';
		// @ts-expect-error an error group is found by its fingerprint
		const withoutFingerprint: IAdminErrorGroup = {
			kind: AdminErrorKind.JOB,
			errorType: 'Error',
			message: 'The run threw',
			status: AdminErrorStatus.NEW,
			firstSeenAt: AT,
			lastSeenAt: AT,
			count: 1,
			tenantsAffected: 0
		};

		expect([unknownSignal, unknownStatus, withoutFingerprint]).toHaveLength(3);
	});
});
