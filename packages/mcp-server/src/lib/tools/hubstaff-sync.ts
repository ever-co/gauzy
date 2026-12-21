import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { explained } from '../common/error-utils';
import { registerReadTool, registerWriteTool, WritePreview } from './tool-conventions';
import { ToolArgs } from './tool-helper';
import { TOOL_HINTS } from './tool-hints';
import { McpToolRoute } from './tool-metadata';

const HUBSTAFF_PATH = '/api/integration/hubstaff';

/** What every Hubstaff sync tool declares: its group and the feature code its routes are gated by. */
const HUBSTAFF_SYNC = { group: 'hubstaff-sync', feature: 'FEATURE_HUBSTAFF_SYNC_RUNS' };

const SYNC_STATE: McpToolRoute = { method: 'GET', path: '/api/integration/hubstaff/:integrationId/sync-state' };
const START_RUN: McpToolRoute = { method: 'POST', path: '/api/integration/hubstaff/:integrationId/runs' };
const RUNS: McpToolRoute = { method: 'GET', path: '/api/integration/hubstaff/:integrationId/runs' };
const RUN: McpToolRoute = { method: 'GET', path: '/api/integration/hubstaff/:integrationId/runs/:runId' };

/** A day as the start route reads it. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The statuses of a run that has not ended: the start route refuses another run while one is listed. */
const LIVE_STATUSES: ReadonlySet<string> = new Set(['PENDING', 'RUNNING', 'COMPENSATING']);

/** What the sync-state route answers that a preview tells: never the connection's tokens, nor when they expire. */
interface SyncStateRow {
	syncMode: string;
	updateMarginHours: number;
	fullRunEveryDays: number;
	timeWatermark?: string | null;
	lastFullRunAt?: string | null;
	hubstaffOrganizationId?: string | null;
	authorizationState: string;
}

interface RunRow {
	id: string;
	status: string;
}

interface RunPage {
	items: RunRow[];
}

interface StartRunArgs extends ToolArgs {
	integrationId: string;
	hubstaffOrganizationId: string;
	start?: string;
	end?: string;
	full?: boolean;
}

interface ListRunsArgs extends ToolArgs {
	integrationId: string;
	cursor?: string;
}

interface GetRunArgs extends ToolArgs {
	integrationId: string;
	runId: string;
}

/** The body of `POST /integration/hubstaff/:integrationId/runs`: the fields of its DTO the call states. */
function startBodyOf(args: StartRunArgs) {
	const { hubstaffOrganizationId, start, end, full } = args;
	return { hubstaffOrganizationId, start, end, full };
}

/** What the run reads, as the connection's state plans it; the server plans the exact days when the run starts. */
function plannedReadOf(state: SyncStateRow, args: StartRunArgs): string {
	if (args.start && args.end) {
		return `The days from ${args.start} to ${args.end}.`;
	}
	if (state.syncMode !== 'CHANGES') {
		return 'Nothing: this connection imports the range it is given.';
	}
	if (!state.timeWatermark) {
		return 'Nothing: this connection has not finished a run yet.';
	}
	return (
		`The changes since ${state.timeWatermark} less the update margin of ${state.updateMarginHours} hours, ` +
		`with a full run when the last one is ${state.fullRunEveryDays} days old or more.`
	);
}

/** Why the start route would refuse the run, or what the run would not do as asked. */
function startWarningsOf(state: SyncStateRow, runs: RunRow[], args: StartRunArgs): string[] {
	const warnings: string[] = [];
	const live = runs.find((run) => LIVE_STATUSES.has(run.status));
	if (live) {
		warnings.push(
			`Run ${live.id} of this connection is still ${live.status}: the route refuses another run with 409 ` +
				'HUBSTAFF_SYNC_IN_PROGRESS until it ends.'
		);
	}
	const daysAsked = !!args.start && !!args.end;
	if (!!args.start !== !!args.end) {
		warnings.push('start and end go together: the route refuses one without the other (400).');
	}
	const otherOrganization =
		!!state.hubstaffOrganizationId && state.hubstaffOrganizationId !== args.hubstaffOrganizationId;
	if (!daysAsked && state.syncMode !== 'CHANGES') {
		warnings.push(
			'This connection imports the range it is given: the route refuses a run without start and end (400).'
		);
	} else if (!daysAsked && (!state.timeWatermark || otherOrganization)) {
		warnings.push(
			'This connection has no run of this Hubstaff organization to continue: the route refuses a run without ' +
				'start and end (400).'
		);
	}
	if (otherOrganization) {
		warnings.push(
			`This connection's progress is of Hubstaff organization ${state.hubstaffOrganizationId}: a run of ` +
				`${args.hubstaffOrganizationId} that succeeds replaces it.`
		);
	}
	if (state.authorizationState === 'EXPIRED') {
		warnings.push(
			'Hubstaff refused the authorization of this connection: the run ends AUTHORIZATION_EXPIRED until the ' +
				'connection is authorized again.'
		);
	}
	return warnings;
}

async function previewStartRun(args: StartRunArgs): Promise<WritePreview> {
	const path = `${HUBSTAFF_PATH}/${args.integrationId}`;
	const state = await apiClient.get<SyncStateRow>(`${path}/sync-state`);
	const page = await apiClient.get<RunPage>(`${path}/runs`);
	const effects = {
		run: { integrationId: args.integrationId, ...startBodyOf(args) },
		connection: {
			syncMode: state.syncMode,
			hubstaffOrganizationId: state.hubstaffOrganizationId ?? null,
			timeWatermark: state.timeWatermark ?? null,
			lastFullRunAt: state.lastFullRunAt ?? null,
			authorizationState: state.authorizationState
		},
		reads: plannedReadOf(state, args)
	};
	return { effects, warnings: startWarningsOf(state, page?.items ?? [], args) };
}

function startRun(args: StartRunArgs) {
	return apiClient.post(`${HUBSTAFF_PATH}/${args.integrationId}/runs`, startBodyOf(args));
}

function registerStartRunTool(server: McpServer): void {
	registerWriteTool<StartRunArgs>(server, {
		name: 'hubstaff_sync_start',
		description:
			"Starts a run of a Hubstaff connection's sync: it imports the Hubstaff organization's projects, clients and " +
			'tasks, and its time, activities and screenshots over the days asked or, for a connection that imports the ' +
			'changes since the last run, over those changes. It can grow and join existing time entries of the same ' +
			'sessions. The run goes on after the answer; follow it with hubstaff_sync_get_run. The preview reads the ' +
			'connection and its runs and warns when the route would refuse the run. Calls POST ' +
			'/integration/hubstaff/:integrationId/runs ' +
			'under INTEGRATION_EDIT, its preview GET /integration/hubstaff/:integrationId/sync-state and GET ' +
			'/integration/hubstaff/:integrationId/runs under INTEGRATION_VIEW, where FEATURE_HUBSTAFF_SYNC_RUNS is on.',
		schema: {
			integrationId: z
				.string()
				.uuid()
				.describe(
					'The Hubstaff connection (integration tenant), for example 6f1c2a4e-8b3d-4c5e-9f60-1a2b3c4d5e6f'
				),
			hubstaffOrganizationId: z
				.string()
				.regex(/^\d{1,20}$/, 'The Hubstaff id, digits only')
				.describe('The Hubstaff organization to import, for example 123456'),
			start: z
				.string()
				.regex(DAY, 'A day, for example 2026-12-01')
				.optional()
				.describe('The first day of the time imported, with end; needed for a first run'),
			end: z
				.string()
				.regex(DAY, 'A day, for example 2026-12-07')
				.optional()
				.describe('The last day of the time imported, with start'),
			full: z.boolean().optional().describe('Read the tasks of every project, whatever the mode')
		},
		metadata: {
			...HUBSTAFF_SYNC,
			permissions: ['INTEGRATION_EDIT', 'INTEGRATION_VIEW'],
			route: START_RUN,
			reads: [SYNC_STATE, RUNS],
			derivedEffects: true
		},
		annotations: TOOL_HINTS.destructive,
		preview: (args) => explained('Could not preview the Hubstaff sync run', () => previewStartRun(args)),
		commit: (args) => explained('Could not start the Hubstaff sync run', () => startRun(args))
	});
}

function registerListRunsTool(server: McpServer): void {
	registerReadTool<ListRunsArgs>(server, {
		name: 'hubstaff_sync_list_runs',
		description:
			"A Hubstaff connection's sync runs, newest first, fifty a page: each with its status, its outcome once " +
			'ended, the days it read, what it imported and the issues it left. Pass the cursor of the answer for the ' +
			'next page (nextCursor; none on the last page). Reads GET /integration/hubstaff/:integrationId/runs ' +
			'under INTEGRATION_VIEW, where ' +
			'FEATURE_HUBSTAFF_SYNC_RUNS is on.',
		schema: {
			integrationId: z.string().uuid().describe('The Hubstaff connection (integration tenant)'),
			cursor: z.string().min(1).optional().describe('The cursor an earlier page answered, for the next page')
		},
		metadata: { ...HUBSTAFF_SYNC, permissions: ['INTEGRATION_VIEW'], route: RUNS },
		read: ({ integrationId, cursor }) =>
			explained('Could not list the Hubstaff sync runs', () =>
				apiClient.get(`${HUBSTAFF_PATH}/${integrationId}/runs`, cursor ? { params: { cursor } } : undefined)
			)
	});
}

function registerGetRunTool(server: McpServer): void {
	registerReadTool<GetRunArgs>(server, {
		name: 'hubstaff_sync_get_run',
		description:
			'One Hubstaff sync run: where it is, what it imported, what it left and why, and how it ended. Reads GET ' +
			'/integration/hubstaff/:integrationId/runs/:runId under INTEGRATION_VIEW, where FEATURE_HUBSTAFF_SYNC_RUNS ' +
			'is on.',
		schema: {
			integrationId: z.string().uuid().describe('The Hubstaff connection (integration tenant)'),
			runId: z.string().uuid().describe('The run, for example the id hubstaff_sync_start answers')
		},
		metadata: { ...HUBSTAFF_SYNC, permissions: ['INTEGRATION_VIEW'], route: RUN },
		read: ({ integrationId, runId }) =>
			explained('Could not read the Hubstaff sync run', () =>
				apiClient.get(`${HUBSTAFF_PATH}/${integrationId}/runs/${runId}`)
			)
	});
}

/**
 * The Hubstaff sync tools, over the sync routes of the Hubstaff plugin: each call runs as the signed-in user, under
 * the route's permission. No answer carries the connection's tokens: the routes answer none.
 */
export function registerHubstaffSyncTools(server: McpServer): void {
	registerStartRunTool(server);
	registerListRunsTool(server);
	registerGetRunTool(server);
}
