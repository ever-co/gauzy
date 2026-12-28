import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { explained } from '../common/error-utils';
import { registerReadTool } from './tool-conventions';
import { ToolArgs } from './tool-helper';
import { McpToolRoute } from './tool-metadata';
import { pageAnswerOf, validateOrganizationContext } from './utils';

const PAY_RUNS_PATH = '/api/payroll-run';
const PAID_TOTALS_PATH = '/api/payroll-run/statistics';

/**
 * What every tool of the pay-run register declares: its group and permission. The register's routes are gated by a
 * permission, not a feature. The tools answer what people are paid, so their calls are logged as private content: the
 * names of the arguments only, never the answer.
 */
const PAY_RUN_REGISTER = { group: 'payroll', permissions: ['ORG_PAYROLL_VIEW'], privateArguments: true };

const PAY_RUN_LIST: McpToolRoute = { method: 'GET', path: PAY_RUNS_PATH };
const PAY_RUN: McpToolRoute = { method: 'GET', path: '/api/payroll-run/:id' };
const PAY_RUN_SUMMARY: McpToolRoute = { method: 'GET', path: '/api/payroll-run/:id/summary' };
const PAID_TOTALS: McpToolRoute = { method: 'GET', path: PAID_TOTALS_PATH };

const DEFAULT_PAGE_SIZE = 20;

const PAY_RUN_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PROCESSING', 'PAID', 'CANCELLED'] as const;
const PAY_RUN_FREQUENCIES = ['WEEKLY', 'BI_WEEKLY', 'SEMI_MONTHLY', 'MONTHLY', 'QUARTERLY', 'ANNUALLY'] as const;

interface PayRunListArgs extends ToolArgs {
	status?: string;
	frequency?: string;
	periodStart?: string;
	periodEnd?: string;
	page?: number;
	limit?: number;
}

interface PayRunArgs extends ToolArgs {
	payrollRunId: string;
}

interface PayRunSummaryArgs extends ToolArgs {
	payrollRunId?: string;
}

/** The query of the routes that read one run or the paid totals: the organization the user is signed in to. */
function organizationQuery() {
	const { organizationId } = validateOrganizationContext();
	return { params: { organizationId } };
}

/** Refuses a period that ends before it starts: the route would answer it with an empty list, as if no run matched. */
function refuseReversedPeriod({ periodStart, periodEnd }: PayRunListArgs): void {
	const reversed = periodStart !== undefined && periodEnd !== undefined && periodStart > periodEnd;
	if (reversed) {
		throw new Error(`periodStart (${periodStart}) must not be after periodEnd (${periodEnd}). Nothing was read.`);
	}
}

/** One page of the register. The route reads its filters and its page as plain query members, not as a `where`. */
async function listPayRuns(args: PayRunListArgs) {
	const { status, frequency, periodStart, periodEnd, page = 1, limit = DEFAULT_PAGE_SIZE } = args;
	refuseReversedPeriod(args);
	const { organizationId } = validateOrganizationContext();
	const params = { organizationId, status, frequency, periodStart, periodEnd, page, limit };
	const answer = await apiClient.get<{ items?: unknown[]; total?: number }>(PAY_RUNS_PATH, { params });
	return pageAnswerOf(answer, page, limit);
}

function readPayRun(payrollRunId: string) {
	return apiClient.get(`${PAY_RUNS_PATH}/${payrollRunId}`, organizationQuery());
}

/** What each employee is paid in one run, or the totals of every paid run: the answer names which of the two it is. */
async function summarizePayRuns({ payrollRunId }: PayRunSummaryArgs) {
	if (payrollRunId === undefined) {
		const paidRunsByCurrency = await apiClient.get<unknown[]>(PAID_TOTALS_PATH, organizationQuery());
		return { paidRunsByCurrency };
	}
	const employees = await apiClient.get<unknown[]>(`${PAY_RUNS_PATH}/${payrollRunId}/summary`, organizationQuery());
	return { payrollRunId, employees };
}

function registerPayRunListTool(server: McpServer): void {
	registerReadTool<PayRunListArgs>(server, {
		name: 'payroll_register_runs_list',
		description:
			"The pay runs of the organization's payroll register, newest pay period first, filtered by status, frequency " +
			'or the start of their pay period, a page at a time: the period, pay date, status, currency and totals of ' +
			'each run, without its lines (payroll_register_run_get). Reads GET /payroll-run under ORG_PAYROLL_VIEW; ' +
			'changes nothing.',
		schema: {
			status: z.enum(PAY_RUN_STATUSES).optional().describe('One status, for example PENDING_APPROVAL'),
			frequency: z.enum(PAY_RUN_FREQUENCIES).optional().describe('One frequency, for example MONTHLY'),
			periodStart: z.iso
				.date()
				.optional()
				.describe('Only runs whose pay period starts on or after this day, for example 2026-01-01'),
			periodEnd: z.iso
				.date()
				.optional()
				.describe('Only runs whose pay period starts (not ends) on or before this day, for example 2026-03-31'),
			page: z.number().int().min(1).optional().describe('The page, from 1 (default 1)'),
			limit: z
				.number()
				.int()
				.min(1)
				.max(100)
				.optional()
				.describe(`Runs per page (default ${DEFAULT_PAGE_SIZE}, at most 100)`)
		},
		metadata: { ...PAY_RUN_REGISTER, route: PAY_RUN_LIST },
		read: (args) => explained('Could not list the pay runs', () => listPayRuns(args))
	});
}

function registerPayRunTool(server: McpServer): void {
	registerReadTool<PayRunArgs>(server, {
		name: 'payroll_register_run_get',
		description:
			'One pay run of the payroll register, by id: its period, pay date, status, currency, totals, approval and ' +
			'every earning and deduction line, each with the id of its employee. Reads GET /payroll-run/:id under ' +
			'ORG_PAYROLL_VIEW; changes nothing.',
		schema: {
			payrollRunId: z.string().uuid().describe('The run, for example an id payroll_register_runs_list answers')
		},
		metadata: { ...PAY_RUN_REGISTER, route: PAY_RUN },
		read: ({ payrollRunId }) => explained('Could not read the pay run', () => readPayRun(payrollRunId))
	});
}

function registerPayRunSummaryTool(server: McpServer): void {
	registerReadTool<PayRunSummaryArgs>(server, {
		name: 'payroll_register_summary',
		description:
			'With payrollRunId, what each employee of that run earns, is deducted and takes home (employees); a line ' +
			'whose employee was removed since counts in the totals of the run but not here. Without it, the totals of ' +
			'every paid run of the organization, one entry per currency (paidRunsByCurrency): never add up two ' +
			'currencies. Reads GET /payroll-run/:id/summary or GET /payroll-run/statistics under ORG_PAYROLL_VIEW; ' +
			'changes nothing.',
		schema: {
			payrollRunId: z
				.string()
				.uuid()
				.optional()
				.describe('The run to break down by employee; left out, the totals of every paid run')
		},
		metadata: { ...PAY_RUN_REGISTER, route: PAY_RUN_SUMMARY, reads: [PAID_TOTALS] },
		read: (args) => explained('Could not summarize the payroll register', () => summarizePayRuns(args))
	});
}

/**
 * The tools of the pay-run register: each reads an existing payroll run route as the signed-in user, in the
 * organization the user is signed in to, under the route's own permission, and writes nothing.
 */
export function registerPayrollProcessingTools(server: McpServer): void {
	registerPayRunListTool(server);
	registerPayRunTool(server);
	registerPayRunSummaryTool(server);
}
