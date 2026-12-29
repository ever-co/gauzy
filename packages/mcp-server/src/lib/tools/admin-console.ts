import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { explained } from '../common/error-utils';
import { registerReadTool, registerWriteTool, WritePreview } from './tool-conventions';
import { ToolArgs } from './tool-helper';
import { TOOL_HINTS } from './tool-hints';
import { McpToolRoute } from './tool-metadata';
import { pageAnswerOf } from './utils';

const JOBS_PATH = '/api/admin/jobs';
const DEAD_LETTERS_PATH = '/api/admin/dead-letters';
const WORKERS_PATH = '/api/admin/workers';
const QUEUES_PATH = '/api/admin/queues';
const PLUGINS_PATH = '/api/admin/plugins';
const SETTINGS_HUB_PATH = '/api/admin/settings-hub';
const DEPLOYMENT_SWITCHES_PATH = '/api/admin/deployment-switches';
const INSTALLATION_SETTINGS_PATH = '/api/admin/installation/settings';

/** What every console tool declares: its group and the feature code its routes are gated by. */
const ADMIN_CONSOLE = { group: 'admin-console', feature: 'FEATURE_ADMIN_CONSOLE' };

const JOB_LIST: McpToolRoute = { method: 'GET', path: '/api/admin/jobs' };
const JOB: McpToolRoute = { method: 'GET', path: '/api/admin/jobs/:jobId' };
const JOB_RUNS: McpToolRoute = { method: 'GET', path: '/api/admin/jobs/:jobId/runs' };
const JOB_RUN_REQUEST: McpToolRoute = { method: 'POST', path: '/api/admin/jobs/:jobId/run' };
const JOB_CONTROL: McpToolRoute = { method: 'PUT', path: '/api/admin/jobs/:jobId/control' };
const DEAD_LETTER_LIST: McpToolRoute = { method: 'GET', path: '/api/admin/dead-letters' };
const DEAD_LETTER: McpToolRoute = { method: 'GET', path: '/api/admin/dead-letters/:id' };
const DEAD_LETTER_REPLAY: McpToolRoute = { method: 'POST', path: '/api/admin/dead-letters/replay' };
const DEAD_LETTER_DISCARD: McpToolRoute = { method: 'POST', path: '/api/admin/dead-letters/discard' };
const WORKER_LIST: McpToolRoute = { method: 'GET', path: '/api/admin/workers' };
const QUEUE_LIST: McpToolRoute = { method: 'GET', path: '/api/admin/queues' };
const PLUGIN_LIST: McpToolRoute = { method: 'GET', path: '/api/admin/plugins' };
const SETTINGS_HUB: McpToolRoute = { method: 'GET', path: '/api/admin/settings-hub' };
const DEPLOYMENT_SWITCHES: McpToolRoute = { method: 'GET', path: '/api/admin/deployment-switches' };
const INSTALLATION_SETTINGS: McpToolRoute = { method: 'GET', path: '/api/admin/installation/settings' };
const INSTALLATION_SETTINGS_UPDATE: McpToolRoute = { method: 'PUT', path: '/api/admin/installation/settings' };

const DEFAULT_PAGE_SIZE = 20;

/** The longest job id the run ledger and the console's tables hold. */
const LONGEST_JOB_ID = 128;
/** The longest schedule the override of a job's control holds. */
const LONGEST_SCHEDULE = 64;
/** The longest reason a change of a job's control keeps. */
const LONGEST_CONTROL_REASON = 1_000;
/** The longest queue or job name the dead-letter store holds. */
const LONGEST_NAME = 128;
/** The most dead letters one replay or discard acts on. */
const MOST_SELECTED_LETTERS = 100;
/** The longest reason a discard keeps. */
const LONGEST_DISCARD_REASON = 255;
/** The longest search the settings hub takes. */
const LONGEST_SETTINGS_SEARCH = 100;
/** The longest address an installation setting takes here. */
const LONGEST_ADDRESS = 2_048;

/**
 * The installation values the console changes: those the platform reads from the installation's global settings,
 * secrets aside. The tool takes no other key, so a secret, such as a write key, never reaches the route.
 */
const CHANGEABLE_SETTINGS = [
	'posthogEnabled',
	'posthogHost',
	'posthogFlushInterval',
	'sentryEnabled',
	'jitsuEnabled',
	'jitsuHost'
] as const;

/** The changeable values that are addresses, which the route stores only without credentials, query or fragment. */
const ADDRESS_SETTINGS: ReadonlySet<string> = new Set(['posthogHost', 'jitsuHost']);

const RUN_STATUSES = ['RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'SKIPPED_OVERLAP', 'SKIPPED_PAUSED'] as const;
const RUN_TRIGGERS = ['SCHEDULED', 'MANUAL', 'RETRY', 'FAN_OUT'] as const;
const DEAD_LETTER_STATUSES = ['NEW', 'REPLAYED', 'DISCARDED'] as const;

/** The status the dead-letter route answers a letter it does not find with. */
const NOT_FOUND = 404;

interface PageArgs extends ToolArgs {
	page?: number;
	limit?: number;
}

interface JobListArgs extends ToolArgs {
	paused?: boolean;
	lastStatus?: string;
}

interface JobArgs extends ToolArgs {
	jobId: string;
}

interface JobControlArgs extends JobArgs {
	paused?: boolean;
	scheduleOverride?: string | null;
	reason: string;
	version: number;
}

interface JobRunsArgs extends JobArgs, PageArgs {
	status?: string;
	trigger?: string;
	startedAfter?: string;
	startedBefore?: string;
}

interface DeadLetterListArgs extends PageArgs {
	queueName?: string;
	jobName?: string;
	status?: string;
	failedAfter?: string;
	failedBefore?: string;
}

interface DeadLetterArgs extends ToolArgs {
	deadLetterId: string;
}

interface DeadLetterSelectionArgs extends ToolArgs {
	deadLetterIds: string[];
}

interface DeadLetterDiscardArgs extends DeadLetterSelectionArgs {
	reason: string;
}

/** What the previews read of a dead letter, as the dead-letter route answers it. */
interface DeadLetterRow {
	queueName: string;
	jobName: string;
	status: string;
	attemptCount: number;
	failedAt: string;
	/** The payload, masked: read only to tell whether the letter carries one. */
	payload?: unknown;
}

/**
 * A selected letter as a preview shows it, never with its payload: what it is and whether it carries a payload to put
 * back on its queue, or that the route finds none.
 */
interface SelectedLetter extends Partial<Omit<DeadLetterRow, 'payload'>> {
	id: string;
	found: boolean;
	hasPayload?: boolean;
}

interface SettingsHubArgs extends ToolArgs {
	q?: string;
}

type InstallationValue = boolean | number | string;

interface InstallationSettingsArgs extends ToolArgs {
	posthogEnabled?: boolean;
	posthogHost?: string;
	posthogFlushInterval?: number;
	sentryEnabled?: boolean;
	jitsuEnabled?: boolean;
	jitsuHost?: string;
}

/** An installation value as the settings route answers it: what the preview reads. */
interface InstallationSettingRow {
	key: string;
	environmentVariable: string | null;
	source: string;
	value: InstallationValue | null;
	writable: boolean;
}

/** A value a call changes, by its setting key. */
interface SettingChange {
	key: string;
	value: InstallationValue;
}

interface ListPage {
	items?: unknown[];
	total?: number;
}

/** The operator's control of a job, as the jobs route answers it: a job never controlled reads at version 0. */
interface JobControl {
	paused: boolean;
	scheduleOverride: string | null;
	version: number;
}

/** What the list filters and the previews read of a job, as the jobs route answers it. */
interface JobRow {
	jobId: string;
	summary: { lastStatus?: string | null } | null;
	control: JobControl;
	pendingRunRequest: { id: string } | null;
}

/** The path of one job: a job id is the installation's own name for it, so it is encoded into the path. */
function jobPathOf(jobId: string): string {
	return `${JOBS_PATH}/${encodeURIComponent(jobId)}`;
}

function offsetOf(page: number, limit: number): number {
	return (page - 1) * limit;
}

/** One page of a console list route, which reads `limit` and `offset`, narrowed by `filters`. */
async function readPage(path: string, filters: Record<string, unknown>, args: PageArgs) {
	const { page = 1, limit = DEFAULT_PAGE_SIZE } = args;
	const params = { ...filters, limit, offset: offsetOf(page, limit) };
	const answer = await apiClient.get<ListPage>(path, { params });
	return pageAnswerOf(answer, page, limit);
}

function matchesPause(job: JobRow, paused: boolean | undefined): boolean {
	if (paused === undefined) {
		return true;
	}
	return job.control.paused === paused;
}

function matchesLastStatus(job: JobRow, lastStatus: string | undefined): boolean {
	if (lastStatus === undefined) {
		return true;
	}
	return job.summary?.lastStatus === lastStatus;
}

/** The installation's jobs: the route lists them all, so the filters are applied here. */
async function listJobs({ paused, lastStatus }: JobListArgs) {
	const jobs = await apiClient.get<JobRow[]>(JOBS_PATH);
	const kept = (jobs ?? []).filter((job) => matchesPause(job, paused) && matchesLastStatus(job, lastStatus));
	return { items: kept, total: kept.length };
}

function readJob(jobId: string): Promise<JobRow> {
	return apiClient.get<JobRow>(jobPathOf(jobId));
}

function listJobRuns(args: JobRunsArgs) {
	const { jobId, status, trigger, startedAfter, startedBefore } = args;
	return readPage(`${jobPathOf(jobId)}/runs`, { status, trigger, startedAfter, startedBefore }, args);
}

function listDeadLetters(args: DeadLetterListArgs) {
	const { queueName, jobName, status, failedAfter, failedBefore } = args;
	return readPage(DEAD_LETTERS_PATH, { queueName, jobName, status, failedAfter, failedBefore }, args);
}

function readSettingsHub({ q }: SettingsHubArgs) {
	return apiClient.get(SETTINGS_HUB_PATH, { params: { q } });
}

function runNowWarningsOf(job: JobRow): string[] {
	const warnings: string[] = [];
	if (job.pendingRunRequest) {
		warnings.push(
			`A run of job ${job.jobId} is already requested and not taken yet: the route will refuse another one.`
		);
	}
	if (job.summary?.lastStatus === 'RUNNING') {
		warnings.push(
			`Job ${job.jobId} was running when it was last summarized: the route refuses a run while one is in flight.`
		);
	}
	if (job.control.paused) {
		warnings.push(`Job ${job.jobId} is paused: the requested run happens once and the job stays paused.`);
	}
	return warnings;
}

async function previewRunNow({ jobId }: JobArgs): Promise<WritePreview> {
	const job = await readJob(jobId);
	const effects = {
		jobId: job.jobId,
		runRequest: { status: 'PENDING' },
		paused: job.control.paused,
		pendingRunRequestId: job.pendingRunRequest?.id ?? null
	};
	return { effects, warnings: runNowWarningsOf(job) };
}

function requestRun({ jobId }: JobArgs) {
	return apiClient.post(`${jobPathOf(jobId)}/run`);
}

/** The override a change leaves: the one it states, trimmed; none when it clears it; the current one when it states none. */
function overrideAfter(current: string | null, stated: string | null | undefined): string | null {
	if (stated === undefined) {
		return current;
	}
	const trimmed = stated?.trim() ?? '';
	if (trimmed.length === 0) {
		return null;
	}
	return trimmed;
}

function controlEffectsOf(job: JobRow, args: JobControlArgs) {
	const { paused, scheduleOverride, version } = job.control;
	return {
		jobId: job.jobId,
		before: { paused, scheduleOverride, version },
		after: {
			paused: args.paused ?? paused,
			scheduleOverride: overrideAfter(scheduleOverride, args.scheduleOverride),
			version: version + 1
		},
		reason: args.reason
	};
}

function controlWarningsOf(job: JobRow, args: JobControlArgs): string[] {
	const warnings: string[] = [];
	const { version } = job.control;
	if (args.version !== version) {
		warnings.push(
			`The control of job ${job.jobId} is at version ${version}, not ${args.version}: the route will refuse ` +
				'this change. Read the job again.'
		);
	}
	const statesChange = args.paused !== undefined || args.scheduleOverride !== undefined;
	if (!statesChange) {
		warnings.push('The change states neither paused nor scheduleOverride: the route will refuse it.');
	}
	const statedSchedule = overrideAfter(null, args.scheduleOverride);
	if (statedSchedule !== null) {
		warnings.push(
			`This preview does not check the schedule "${statedSchedule}": the route checks it, and may refuse it with ` +
				'ADMIN_SCHEDULE_INVALID.'
		);
	}
	return warnings;
}

async function previewControl(args: JobControlArgs): Promise<WritePreview> {
	const job = await readJob(args.jobId);
	return { effects: controlEffectsOf(job, args), warnings: controlWarningsOf(job, args) };
}

/** The body of `PUT /admin/jobs/:jobId/control`: the fields of its DTO. */
function changeControl(args: JobControlArgs) {
	const { jobId, paused, scheduleOverride, reason, version } = args;
	return apiClient.put(`${jobPathOf(jobId)}/control`, { paused, scheduleOverride, reason, version });
}

function httpStatusOf(error: unknown): unknown {
	return (error as { response?: { status?: unknown } } | undefined)?.response?.status;
}

/** One selected letter, its payload left out; a letter the route does not find is shown as not found. */
async function readSelectedLetter(id: string): Promise<SelectedLetter> {
	try {
		const letter = await apiClient.get<DeadLetterRow>(`${DEAD_LETTERS_PATH}/${id}`);
		const { queueName, jobName, status, attemptCount, failedAt } = letter;
		const hasPayload = letter.payload !== null && letter.payload !== undefined;
		return { id, found: true, queueName, jobName, status, attemptCount, failedAt, hasPayload };
	} catch (error) {
		if (httpStatusOf(error) !== NOT_FOUND) {
			throw error;
		}
		return { id, found: false };
	}
}

/**
 * The letters a selection names, each once, as the route's service matches them: trimmed and in lower case. The
 * preview reads and the commit sends this same selection, since the route refuses a whole request that repeats an id.
 */
function selectedLetterIdsOf(ids: string[]): string[] {
	const normalized = ids.map((id) => id.trim().toLowerCase());
	return [...new Set(normalized)];
}

/** Each selected letter, read in turn: a selection holds at most a hundred. */
async function readSelection(selected: string[]): Promise<SelectedLetter[]> {
	const letters: SelectedLetter[] = [];
	for (const id of selected) {
		letters.push(await readSelectedLetter(id));
	}
	return letters;
}

function isNewLetter(letter: SelectedLetter): boolean {
	return letter.status === 'NEW';
}

function letterWarningsOf(letter: SelectedLetter): string[] {
	if (!letter.found) {
		return [`Dead letter ${letter.id} was not found: the route will refuse it.`];
	}
	if (!isNewLetter(letter)) {
		return [`Dead letter ${letter.id} is ${letter.status}: the route acts on a letter once, and will refuse it.`];
	}
	return [];
}

/** Whether a replay puts a letter back on its queue: a new letter that carries a payload. The route refuses any other. */
function isReplayable(letter: SelectedLetter): boolean {
	return isNewLetter(letter) && letter.hasPayload === true;
}

function replayWarningsOf(letter: SelectedLetter): string[] {
	const lacksPayload = isNewLetter(letter) && letter.hasPayload !== true;
	if (lacksPayload) {
		return [
			`Dead letter ${letter.id} carries no payload to put back on its queue: the route will refuse it. Discard it ` +
				'with a reason instead.'
		];
	}
	return [];
}

/**
 * What a replay or a discard would act on: every selected letter as it stands, the ones still new (the only ones the
 * route acts on), and a warning for each other one.
 */
async function selectionPreviewOf(ids: string[]) {
	const selected = selectedLetterIdsOf(ids);
	const letters = await readSelection(selected);
	const actedOn = letters.filter(isNewLetter).map((letter) => letter.id);
	const warnings = letters.flatMap(letterWarningsOf);
	if (selected.length < ids.length) {
		warnings.push('A letter is named more than once: the route acts on it once.');
	}
	return { letters, actedOn, warnings };
}

async function previewReplay({ deadLetterIds }: DeadLetterSelectionArgs): Promise<WritePreview> {
	const { letters, warnings } = await selectionPreviewOf(deadLetterIds);
	const replayed = letters.filter(isReplayable).map((letter) => letter.id);
	return { effects: { letters, replayed }, warnings: [...warnings, ...letters.flatMap(replayWarningsOf)] };
}

async function previewDiscard({ deadLetterIds, reason }: DeadLetterDiscardArgs): Promise<WritePreview> {
	const { letters, actedOn, warnings } = await selectionPreviewOf(deadLetterIds);
	return { effects: { letters, discarded: actedOn, reason }, warnings };
}

function replayDeadLetters({ deadLetterIds }: DeadLetterSelectionArgs) {
	const ids = selectedLetterIdsOf(deadLetterIds);
	return apiClient.post(`${DEAD_LETTERS_PATH}/replay`, { ids });
}

function discardDeadLetters({ deadLetterIds, reason }: DeadLetterDiscardArgs) {
	const ids = selectedLetterIdsOf(deadLetterIds);
	return apiClient.post(`${DEAD_LETTERS_PATH}/discard`, { ids, reason });
}

/** The values a call states, in the order of the settings page. */
function statedChangesOf(args: InstallationSettingsArgs): SettingChange[] {
	const changes: SettingChange[] = [];
	for (const key of CHANGEABLE_SETTINGS) {
		const value = args[key];
		if (value !== undefined) {
			changes.push({ key, value });
		}
	}
	return changes;
}

/** Whether the route stores an address as given: an http or https address without credentials, query or fragment. */
function isStorableAddress(address: string): boolean {
	let url: URL;
	try {
		url = new URL(address.trim());
	} catch {
		return false;
	}
	const isWeb = url.protocol === 'http:' || url.protocol === 'https:';
	const isAnonymous = url.username === '' && url.password === '';
	const isPlain = url.search === '' && url.hash === '';
	return isWeb && isAnonymous && isPlain;
}

function changeEffectOf({ key, value }: SettingChange, setting: InstallationSettingRow | undefined) {
	return { key, before: setting?.value ?? null, source: setting?.source ?? null, after: value };
}

function changeWarningsOf({ key, value }: SettingChange, setting: InstallationSettingRow | undefined): string[] {
	if (!setting?.writable) {
		return [`${key} is not a value the console may change here: the route will refuse the change.`];
	}
	const isRefusedAddress = ADDRESS_SETTINGS.has(key) && !isStorableAddress(String(value));
	if (isRefusedAddress) {
		return [
			`${key} must be an http or https address without credentials, query or fragment: the route will refuse ` +
				'the change.'
		];
	}
	if (setting.value === value) {
		return [`${key} is already ${value}.`];
	}
	if (setting.source === 'ENVIRONMENT') {
		return [
			`${key} is read from ${setting.environmentVariable} today: the setting takes its place for every tenant ` +
				'without a value of its own.'
		];
	}
	return [];
}

async function previewInstallationSettings(args: InstallationSettingsArgs): Promise<WritePreview> {
	const changes = statedChangesOf(args);
	const settings = await apiClient.get<InstallationSettingRow[]>(INSTALLATION_SETTINGS_PATH);
	const byKey = new Map((settings ?? []).map((setting) => [setting.key, setting]));
	const effects = { changes: changes.map((change) => changeEffectOf(change, byKey.get(change.key))) };
	const warnings = changes.flatMap((change) => changeWarningsOf(change, byKey.get(change.key)));
	if (changes.length === 0) {
		warnings.push('The call states no setting: nothing is written.');
	}
	return { effects, warnings };
}

/** The body of `PUT /admin/installation/settings`: the stated values, by setting key. */
function updateInstallationSettings(args: InstallationSettingsArgs) {
	const entries = statedChangesOf(args).map(({ key, value }): [string, InstallationValue] => [key, value]);
	return apiClient.put(INSTALLATION_SETTINGS_PATH, { values: Object.fromEntries(entries) });
}

/** An instant a console route reads as a date. */
function instant(description: string) {
	return z.string().datetime({ offset: true }).describe(description);
}

/** The inputs of a page of a list tool. */
const PAGE_SCHEMA = {
	page: z.number().int().min(1).optional().describe('The page, from 1 (default 1)'),
	limit: z.number().int().min(1).max(100).optional().describe('Rows per page (default 20, at most 100)')
};

/** Whether a job id stays in its own segment of the path: `.` and `..` are collapsed out of a URL, encoded or not. */
function isPathSafeJobId(jobId: string): boolean {
	return jobId !== '.' && jobId !== '..';
}

const JOB_ID = z
	.string()
	.min(1)
	.max(LONGEST_JOB_ID)
	.refine(isPathSafeJobId, 'A job id cannot be "." or ".."')
	.describe('The job, by its id, for example a jobId admin_jobs_list answers');

/** Said of every route the operator guard keeps: who reaches it besides the permission. */
const OPERATOR_ONLY =
	'for the operator of the installation (a super admin it names in EVER_OPERATOR_USER_IDS, or the super admin of ' +
	'its only tenant), where FEATURE_ADMIN_CONSOLE is on';

function registerJobListTool(server: McpServer): void {
	registerReadTool<JobListArgs>(server, {
		name: 'admin_jobs_list',
		description:
			"The installation's scheduled jobs, each with its last outcome (last run, status, duration, next run, " +
			'runs and failures over 14 days, failures in a row), its control (paused, schedule override, reason, ' +
			'version) and the run requested and not taken yet, filtered by whether it is paused or by its last ' +
			`status. Reads GET /admin/jobs under ADMIN_JOBS_VIEW, ${OPERATOR_ONLY}.`,
		schema: {
			paused: z.boolean().optional().describe('Only the paused jobs (true) or the running ones (false)'),
			lastStatus: z
				.enum(RUN_STATUSES)
				.optional()
				.describe('Only the jobs whose last run ended so, for example FAILED')
		},
		metadata: { ...ADMIN_CONSOLE, permissions: ['ADMIN_JOBS_VIEW'], route: JOB_LIST },
		read: (args) => explained('Could not list the jobs', () => listJobs(args))
	});
}

function registerJobGetTool(server: McpServer): void {
	registerReadTool<JobArgs>(server, {
		name: 'admin_job_get',
		description:
			'One job with its last outcome, its control (paused, schedule override, reason and the version a change ' +
			'states) and the run requested and not taken yet. Reads GET /admin/jobs/:jobId under ADMIN_JOBS_VIEW, ' +
			`${OPERATOR_ONLY}.`,
		schema: { jobId: JOB_ID },
		metadata: { ...ADMIN_CONSOLE, permissions: ['ADMIN_JOBS_VIEW'], route: JOB },
		read: ({ jobId }) => explained('Could not read the job', () => readJob(jobId))
	});
}

function registerJobRunsTool(server: McpServer): void {
	registerReadTool<JobRunsArgs>(server, {
		name: 'admin_job_runs',
		description:
			"A job's run ledger, newest first: each attempt with its trigger, status, attempt count, start, end, " +
			'duration, the process that ran it, its last error and the operator who asked for a manual run, ' +
			'filtered by status, trigger and start, a page at a time. Reads GET /admin/jobs/:jobId/runs under ' +
			`ADMIN_JOBS_VIEW, ${OPERATOR_ONLY}.`,
		schema: {
			jobId: JOB_ID,
			status: z.enum(RUN_STATUSES).optional().describe('One status, for example FAILED'),
			trigger: z.enum(RUN_TRIGGERS).optional().describe('One trigger, for example MANUAL'),
			startedAfter: instant('Runs started at or after, for example 2026-11-30T00:00:00Z').optional(),
			startedBefore: instant('Runs started before, for example 2026-12-01T00:00:00Z').optional(),
			...PAGE_SCHEMA
		},
		metadata: { ...ADMIN_CONSOLE, permissions: ['ADMIN_JOBS_VIEW'], route: JOB_RUNS },
		read: (args) => explained('Could not list the runs of the job', () => listJobRuns(args))
	});
}

function registerJobRunNowTool(server: McpServer): void {
	registerWriteTool<JobArgs>(server, {
		name: 'admin_job_run_now',
		description:
			'Asks for a run of a job now: a pending run request, which a process that registered the job takes within ' +
			'about ten seconds and runs once, a paused job included, recorded in the ledger with the MANUAL trigger. ' +
			'The route refuses it while a run of the job is in flight or already requested. The preview reads the job ' +
			'and warns where the route would refuse. Calls POST /admin/jobs/:jobId/run under ADMIN_JOBS_MANAGE, its ' +
			`preview GET /admin/jobs/:jobId under ADMIN_JOBS_VIEW, ${OPERATOR_ONLY}.`,
		schema: { jobId: JOB_ID },
		metadata: {
			...ADMIN_CONSOLE,
			permissions: ['ADMIN_JOBS_MANAGE', 'ADMIN_JOBS_VIEW'],
			route: JOB_RUN_REQUEST,
			reads: [JOB],
			derivedEffects: true
		},
		annotations: TOOL_HINTS.write,
		preview: (args) => explained('Could not preview a run of the job', () => previewRunNow(args)),
		commit: (args) => explained('Could not request a run of the job', () => requestRun(args))
	});
}

function registerJobControlTool(server: McpServer): void {
	registerWriteTool<JobControlArgs>(server, {
		name: 'admin_job_control',
		description:
			'Pauses or resumes a job, or sets or clears its schedule override, with the reason the operators read ' +
			'later. A paused job skips its scheduled runs; a run asked for with admin_job_run_now still runs once. The ' +
			"change is made against the control's version: the route refuses it once the control changed since that " +
			'version was read, and refuses a schedule no job can run on. The preview reads the job and shows its ' +
			'control before and after. Calls PUT /admin/jobs/:jobId/control under ADMIN_JOBS_MANAGE, its preview ' +
			`GET /admin/jobs/:jobId under ADMIN_JOBS_VIEW, ${OPERATOR_ONLY}.`,
		schema: {
			jobId: JOB_ID,
			paused: z.boolean().optional().describe('true pauses the job, false resumes it; unchanged when omitted'),
			scheduleOverride: z
				.string()
				.max(LONGEST_SCHEDULE)
				.nullable()
				.optional()
				.describe(
					'A cron expression, for example "0 3 * * *", or every:<milliseconds> from every:1000; null or "" ' +
						'clears it, so the declared schedule applies again; unchanged when omitted'
				),
			reason: z.string().min(1).max(LONGEST_CONTROL_REASON).describe('Why, as the operators read it later'),
			version: z
				.number()
				.int()
				.min(0)
				.describe("The control's version as admin_job_get answers it; 0 for a job never controlled")
		},
		metadata: {
			...ADMIN_CONSOLE,
			permissions: ['ADMIN_JOBS_MANAGE', 'ADMIN_JOBS_VIEW'],
			route: JOB_CONTROL,
			reads: [JOB],
			derivedEffects: false
		},
		annotations: TOOL_HINTS.destructive,
		preview: (args) => explained('Could not preview the change of the job', () => previewControl(args)),
		commit: (args) => explained('Could not change the control of the job', () => changeControl(args))
	});
}

function registerDeadLetterListTool(server: McpServer): void {
	registerReadTool<DeadLetterListArgs>(server, {
		name: 'admin_dead_letters',
		description:
			'The dead letters of the installation, the jobs of every tenant that exhausted their attempts, newest ' +
			'failure first: queue, job, status, attempts, failure, last error, payload size, and who replayed or ' +
			'discarded each, filtered by queue, job, status and failure, a page at a time. No payload: ' +
			'admin_dead_letter_get reads one letter with its payload, secrets masked. Reads GET /admin/dead-letters ' +
			`under ADMIN_JOBS_MANAGE, ${OPERATOR_ONLY}.`,
		schema: {
			queueName: z.string().min(1).max(LONGEST_NAME).optional().describe('One queue, for example webhooks'),
			jobName: z.string().min(1).max(LONGEST_NAME).optional().describe('One job name, for example deliver'),
			status: z.enum(DEAD_LETTER_STATUSES).optional().describe('One status, for example NEW'),
			failedAfter: instant('Letters that failed at or after, for example 2026-11-30T00:00:00Z').optional(),
			failedBefore: instant('Letters that failed before, for example 2026-12-01T00:00:00Z').optional(),
			...PAGE_SCHEMA
		},
		metadata: { ...ADMIN_CONSOLE, permissions: ['ADMIN_JOBS_MANAGE'], route: DEAD_LETTER_LIST },
		read: (args) => explained('Could not list the dead letters', () => listDeadLetters(args))
	});
}

function registerDeadLetterGetTool(server: McpServer): void {
	registerReadTool<DeadLetterArgs>(server, {
		name: 'admin_dead_letter_get',
		description:
			'One dead letter with its payload and failure detail, every secret in them masked by the route. Reads ' +
			`GET /admin/dead-letters/:id under ADMIN_JOBS_MANAGE, ${OPERATOR_ONLY}.`,
		schema: {
			deadLetterId: z.string().uuid().describe('The dead letter, for example an id admin_dead_letters answers')
		},
		metadata: { ...ADMIN_CONSOLE, permissions: ['ADMIN_JOBS_MANAGE'], route: DEAD_LETTER },
		read: ({ deadLetterId }) =>
			explained('Could not read the dead letter', () => apiClient.get(`${DEAD_LETTERS_PATH}/${deadLetterId}`))
	});
}

const DEAD_LETTER_SELECTION = z
	.array(z.string().uuid())
	.min(1)
	.max(MOST_SELECTED_LETTERS)
	.describe('The dead letters, at most 100, for example ids admin_dead_letters answers');

/** Said of both dead-letter writes: what the route does with a selection it cannot act on whole. */
const SELECTION_RULE =
	'A letter already replayed or discarded is refused and the others go through; when none can be acted on the ' +
	'route refuses the request. The preview reads each letter (never its payload) and warns of those the route would ' +
	'refuse.';

function registerDeadLetterReplayTool(server: McpServer): void {
	registerWriteTool<DeadLetterSelectionArgs>(server, {
		name: 'admin_dead_letter_replay',
		description:
			'Puts each selected dead letter back on its queue, once: its job runs again as a new job with the stored ' +
			'payload, in the tenant it belongs to, and the letter is kept as REPLAYED with who replayed it. When the ' +
			`queue is unavailable nothing is replayed. ${SELECTION_RULE} Calls POST /admin/dead-letters/replay under ` +
			`ADMIN_JOBS_MANAGE, its preview GET /admin/dead-letters/:id, ${OPERATOR_ONLY}.`,
		schema: { deadLetterIds: DEAD_LETTER_SELECTION },
		metadata: {
			...ADMIN_CONSOLE,
			permissions: ['ADMIN_JOBS_MANAGE'],
			route: DEAD_LETTER_REPLAY,
			reads: [DEAD_LETTER],
			derivedEffects: true
		},
		annotations: TOOL_HINTS.destructive,
		preview: (args) => explained('Could not preview the replay', () => previewReplay(args)),
		commit: (args) => explained('Could not replay the dead letters', () => replayDeadLetters(args))
	});
}

function registerDeadLetterDiscardTool(server: McpServer): void {
	registerWriteTool<DeadLetterDiscardArgs>(server, {
		name: 'admin_dead_letter_discard',
		description:
			'Discards each selected dead letter with the reason: it is never retried, and the letter is kept as ' +
			`DISCARDED with the reason and who discarded it. ${SELECTION_RULE} Calls POST /admin/dead-letters/discard ` +
			`under ADMIN_JOBS_MANAGE, its preview GET /admin/dead-letters/:id, ${OPERATOR_ONLY}.`,
		schema: {
			deadLetterIds: DEAD_LETTER_SELECTION,
			reason: z
				.string()
				.min(1)
				.max(LONGEST_DISCARD_REASON)
				.describe('Why the letters are not worth retrying, as the operators read it later')
		},
		metadata: {
			...ADMIN_CONSOLE,
			permissions: ['ADMIN_JOBS_MANAGE'],
			route: DEAD_LETTER_DISCARD,
			reads: [DEAD_LETTER],
			derivedEffects: false
		},
		annotations: TOOL_HINTS.destructive,
		preview: (args) => explained('Could not preview the discard', () => previewDiscard(args)),
		commit: (args) => explained('Could not discard the dead letters', () => discardDeadLetters(args))
	});
}

function registerWorkerListTool(server: McpServer): void {
	registerReadTool<ToolArgs>(server, {
		name: 'admin_workers',
		description:
			"The installation's processes, the most recently seen first: kind, release, start, last report, whether " +
			'it is lost (silent for 2 minutes), the jobs it registered and the queues it serves. Reads ' +
			`GET /admin/workers under ADMIN_JOBS_VIEW, ${OPERATOR_ONLY}.`,
		schema: {},
		metadata: { ...ADMIN_CONSOLE, permissions: ['ADMIN_JOBS_VIEW'], route: WORKER_LIST },
		read: () => explained('Could not list the workers', () => apiClient.get(WORKERS_PATH))
	});
}

function registerQueueListTool(server: McpServer): void {
	registerReadTool<ToolArgs>(server, {
		name: 'admin_queues',
		description:
			'How the installation runs its background work (on queues or inline), each queue with its counts ' +
			'(waiting, active, delayed, completed, failed, oldest wait, per minute) and the processes that serve it, ' +
			'and the backlog of the event outbox and of the webhook deliveries. Reads GET /admin/queues under ' +
			`ADMIN_JOBS_VIEW, ${OPERATOR_ONLY}.`,
		schema: {},
		metadata: { ...ADMIN_CONSOLE, permissions: ['ADMIN_JOBS_VIEW'], route: QUEUE_LIST },
		read: () => explained('Could not read the queues', () => apiClient.get(QUEUES_PATH))
	});
}

function registerPluginListTool(server: McpServer): void {
	registerReadTool<ToolArgs>(server, {
		name: 'admin_plugins',
		description:
			'The plugins each live process of the installation loaded, as its last report states them. Reads ' +
			`GET /admin/plugins under ADMIN_JOBS_VIEW, ${OPERATOR_ONLY}.`,
		schema: {},
		metadata: { ...ADMIN_CONSOLE, permissions: ['ADMIN_JOBS_VIEW'], route: PLUGIN_LIST },
		read: () => explained('Could not list the plugins', () => apiClient.get(PLUGINS_PATH))
	});
}

function registerSettingsHubTool(server: McpServer): void {
	registerReadTool<SettingsHubArgs>(server, {
		name: 'admin_settings_hub',
		description:
			'The settings pages the signed-in user may open, by area, each with the settings it holds (names only, ' +
			'never a value), searched by page and setting name. Reads GET /admin/settings-hub, open to every user ' +
			'of a tenant with FEATURE_ADMIN_CONSOLE on: each page is filtered by its own permissions and feature.',
		schema: {
			q: z
				.string()
				.min(1)
				.max(LONGEST_SETTINGS_SEARCH)
				.optional()
				.describe('Words to find in page and setting names, for example invoice; every page when omitted')
		},
		metadata: { ...ADMIN_CONSOLE, permissions: [], route: SETTINGS_HUB },
		read: (args) => explained('Could not read the settings hub', () => readSettingsHub(args))
	});
}

function registerDeploymentSwitchesTool(server: McpServer): void {
	registerReadTool<ToolArgs>(server, {
		name: 'admin_deployment_switches',
		description:
			'The deployment switches of the installation, read-only: each environment variable, how it is set ' +
			'(never its value), whether this process loaded its plugins and whether the feature catalogue holds ' +
			`their features. Reads GET /admin/deployment-switches under TENANT_SETTING, ${OPERATOR_ONLY}.`,
		schema: {},
		metadata: { ...ADMIN_CONSOLE, permissions: ['TENANT_SETTING'], route: DEPLOYMENT_SWITCHES },
		read: () => explained('Could not list the deployment switches', () => apiClient.get(DEPLOYMENT_SWITCHES_PATH))
	});
}

function registerInstallationSettingsTool(server: McpServer): void {
	registerReadTool<ToolArgs>(server, {
		name: 'admin_installation_settings',
		description:
			"The installation's effective configuration: each value with its area, kind, environment variable, " +
			'source (environment, global setting or default) and whether the console may change it. A secret says ' +
			'only whether it is set, never its value. Reads GET /admin/installation/settings under GLOBAL_SETTING, ' +
			`${OPERATOR_ONLY}.`,
		schema: {},
		metadata: { ...ADMIN_CONSOLE, permissions: ['GLOBAL_SETTING'], route: INSTALLATION_SETTINGS },
		read: () =>
			explained('Could not read the installation settings', () => apiClient.get(INSTALLATION_SETTINGS_PATH))
	});
}

/** An address an installation setting takes. */
function address(description: string) {
	return z.string().url().max(LONGEST_ADDRESS).describe(description);
}

function registerInstallationSettingsUpdateTool(server: McpServer): void {
	registerWriteTool<InstallationSettingsArgs>(server, {
		name: 'admin_installation_settings_update',
		description:
			"Changes installation values the platform reads from the installation's global settings, above the " +
			'environment, for every tenant without a value of its own: whether product analytics, error tracking and ' +
			'event collection are on, the addresses analytics and events are sent to, and how often analytics are ' +
			'sent. It takes no secret: a write key or an error tracking address keeps being set where it is set today, ' +
			'and a key the tool does not offer never reaches the route. Its arguments are never logged. The preview ' +
			'reads the settings and shows each value before and after, with a warning where the route would refuse ' +
			'it or where the value takes the place of one read from the environment. Calls ' +
			'PUT /admin/installation/settings under GLOBAL_SETTING, its preview GET /admin/installation/settings, ' +
			`${OPERATOR_ONLY}.`,
		schema: {
			posthogEnabled: z.boolean().optional().describe('Product analytics on (true) or off (false)'),
			posthogHost: address(
				'The address product analytics are sent to, for example https://analytics.acme.example'
			).optional(),
			posthogFlushInterval: z
				.number()
				.int()
				.positive()
				.optional()
				.describe('How often product analytics are sent, in milliseconds, for example 10000'),
			sentryEnabled: z
				.boolean()
				.optional()
				.describe('Error tracking on (true) or off (false), while its address is configured'),
			jitsuEnabled: z
				.boolean()
				.optional()
				.describe('Event collection on (true) or off (false), while its address and write key are configured'),
			jitsuHost: address(
				'The address events are collected at, for example https://events.acme.example'
			).optional()
		},
		metadata: {
			...ADMIN_CONSOLE,
			permissions: ['GLOBAL_SETTING'],
			route: INSTALLATION_SETTINGS_UPDATE,
			reads: [INSTALLATION_SETTINGS],
			derivedEffects: false,
			privateArguments: true
		},
		annotations: TOOL_HINTS.destructive,
		preview: (args) =>
			explained('Could not preview the installation settings', () => previewInstallationSettings(args)),
		commit: (args) =>
			explained('Could not change the installation settings', () => updateInstallationSettings(args))
	});
}

/**
 * The administration console tools, over the console routes: each call runs as the signed-in user, under the route's
 * own permission and feature code, and the installation routes for the operator of the installation only. No tool
 * takes a tenant or an organization. The writing tools answer a preview unless called with `preview: false`.
 */
export function registerAdminConsoleTools(server: McpServer): void {
	registerJobListTool(server);
	registerJobGetTool(server);
	registerJobRunsTool(server);
	registerJobRunNowTool(server);
	registerJobControlTool(server);
	registerDeadLetterListTool(server);
	registerDeadLetterGetTool(server);
	registerDeadLetterReplayTool(server);
	registerDeadLetterDiscardTool(server);
	registerWorkerListTool(server);
	registerQueueListTool(server);
	registerPluginListTool(server);
	registerSettingsHubTool(server);
	registerDeploymentSwitchesTool(server);
	registerInstallationSettingsTool(server);
	registerInstallationSettingsUpdateTool(server);
}
