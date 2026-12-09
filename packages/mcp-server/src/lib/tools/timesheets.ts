import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { explained } from '../common/error-utils';
import { registerReadTool } from './tool-conventions';
import { McpToolGroup } from './tool-groups';
import { ToolArgs } from './tool-helper';
import { McpToolRoute } from './tool-metadata';
import { pageOf, validateOrganizationContext } from './utils';

const TIMESHEETS_GROUP = 'timesheets';

/** The timesheet tools: registered only where `GAUZY_MCP_TOOLS_TIMESHEETS` is exactly `true`, granted by `timesheets:read`. */
export const TIMESHEETS_TOOL_GROUP: Readonly<McpToolGroup> = Object.freeze({
	key: TIMESHEETS_GROUP,
	enabledByDefault: false
});

/** What every timesheet tool declares: its group. The timesheet routes are gated by a permission, not a feature. */
const TIMESHEETS = { group: TIMESHEETS_GROUP, permissions: ['CAN_APPROVE_TIMESHEET'] };

const TIMESHEETS_PATH = '/api/timesheet';

const TIMESHEET_LIST: McpToolRoute = { method: 'GET', path: TIMESHEETS_PATH };
const TIMESHEET: McpToolRoute = { method: 'GET', path: `${TIMESHEETS_PATH}/:id` };

/** `TimesheetStatus` of the API: the statuses a timesheet moves through from a draft to its approval. */
export const TIMESHEET_STATUSES = ['DRAFT', 'PENDING', 'IN REVIEW', 'DENIED', 'APPROVED'] as const;

const DEFAULT_PAGE_SIZE = 20;
/**
 * The API reads `employeeIds[]=…` with Express's extended query parser, whose `qs` turns a list of more than 20 items
 * into an object that the route's `@IsArray()` refuses, so 20 is the most one call can filter on.
 */
const MOST_EMPLOYEES = 20;

/** An ISO 8601 date (`2026-03-01`) or date and time (`2026-03-01T09:00:00Z`) the route's date check accepts. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

interface TimesheetListArgs extends ToolArgs {
	startDate?: string;
	endDate?: string;
	status?: Array<(typeof TIMESHEET_STATUSES)[number]>;
	employeeIds?: string[];
	page?: number;
	limit?: number;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Whether the day of the date exists: `2026-02-30` does not, though a lenient parser reads it as 2 March. */
export function isCalendarDate(value: string): boolean {
	if (!ISO_DATE.test(value) || Number.isNaN(Date.parse(value))) {
		return false;
	}
	const [year, month, day] = value.slice(0, 10).split('-').map(Number);
	const date = new Date(Date.UTC(year, month - 1, day));
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * The end of a range as the route should read it: a date without a time is read by the route as the start of that day
 * (UTC), which would leave the whole last day out, so it is sent as the last millisecond of the day.
 */
export function endOfRange(endDate: string): string {
	if (DATE_ONLY.test(endDate)) {
		return `${endDate}T23:59:59.999Z`;
	}
	return endDate;
}

/** The first and last millisecond of the current month (UTC), the range the route reads when it is given no dates. */
export function currentMonth(now: Date = new Date()): { start: string; end: string } {
	const year = now.getUTCFullYear();
	const month = now.getUTCMonth();
	return {
		start: new Date(Date.UTC(year, month, 1)).toISOString(),
		end: new Date(Date.UTC(year, month + 1, 1) - 1).toISOString()
	};
}

/**
 * The range the list route is sent: none when no date is given (the route reads the current month), otherwise both
 * ends, the missing one filled in with the current month's start or end. The route reads a lone start against "now"
 * and fails a lone end before this month, so one end is never sent alone.
 */
export function rangeOf({ startDate, endDate }: Pick<TimesheetListArgs, 'startDate' | 'endDate'>) {
	if (!startDate && !endDate) {
		return undefined;
	}
	const month = currentMonth();
	return { startDate: startDate ?? month.start, endDate: endDate ? endOfRange(endDate) : month.end };
}

/** A date the route accepts, so a malformed or impossible one is refused before any call. */
function isoDate(description: string) {
	const date = z.string().refine(isCalendarDate, 'An ISO 8601 date that exists, for example 2026-03-01');
	return date.optional().describe(description);
}

/** The query the list route reads: the organization, and each filter only when it is given. */
function queryOf(args: TimesheetListArgs) {
	const { status, employeeIds } = args;
	const { organizationId, tenantId } = validateOrganizationContext();
	return {
		organizationId,
		...(tenantId && { tenantId }),
		...rangeOf(args),
		...(status && status.length > 0 && { status }),
		...(employeeIds && employeeIds.length > 0 && { employeeIds })
	};
}

/**
 * One page of the timesheets the list route answers, which answers them whole: those of the current month unless a
 * date range is given, and of the signed-in employee only unless the user may change the selected employee.
 */
async function listTimesheets(args: TimesheetListArgs) {
	const { page = 1, limit = DEFAULT_PAGE_SIZE } = args;
	// The route refuses a start that is not strictly before the end (`IsBeforeDate`), so a range of one instant too;
	// a date-only end is its last millisecond, which keeps a one-day range (`2026-03-31` to `2026-03-31`) valid. A
	// missing end is this month's, so a lone start after this month or a lone end before it is refused here too.
	const range = rangeOf(args);
	if (range && Date.parse(range.startDate) >= Date.parse(range.endDate)) {
		throw new Error(
			`startDate must be before endDate (a missing end is this month's: ${range.startDate} to ${range.endDate}). Nothing was read.`
		);
	}
	const timesheets = await apiClient.get<unknown>(TIMESHEETS_PATH, { params: queryOf(args) });
	const rows = Array.isArray(timesheets) ? timesheets : [];
	return pageOf(rows, page, limit);
}

function registerTimesheetListTool(server: McpServer): void {
	registerReadTool<TimesheetListArgs>(server, {
		name: 'timesheets_list',
		description:
			'The timesheets of the organization, for a date range, filtered by status (DRAFT, PENDING, IN REVIEW, ' +
			'DENIED, APPROVED) or by employee, a page at a time: the way to find the timesheets that wait for approval. ' +
			'Without dates the timesheets of the current month. A user with an employee profile but without the right to ' +
			'change the selected employee sees only their own (the API replaces the employeeIds filter with their own ' +
			'employee). ' +
			'Reads GET /timesheet under CAN_APPROVE_TIMESHEET; changes nothing.',
		schema: {
			startDate: isoDate('The start of the range, for example 2026-03-01 (default: the start of this month)'),
			endDate: isoDate(
				'The end of the range, for example 2026-03-31, which includes that whole day (default: the end of this month)'
			),
			status: z
				.array(z.enum(TIMESHEET_STATUSES))
				.max(TIMESHEET_STATUSES.length)
				.optional()
				.describe('Only the timesheets in one of these statuses, for example ["PENDING"] for those to approve'),
			employeeIds: z
				.array(z.string().uuid())
				.max(MOST_EMPLOYEES)
				.optional()
				.describe(`Only the timesheets of these employees (at most ${MOST_EMPLOYEES})`),
			page: z.number().int().min(1).optional().describe('The page, from 1 (default 1)'),
			limit: z
				.number()
				.int()
				.min(1)
				.max(100)
				.optional()
				.describe(`Timesheets per page (default ${DEFAULT_PAGE_SIZE}, at most 100)`)
		},
		metadata: { ...TIMESHEETS, route: TIMESHEET_LIST },
		read: (args) => explained('Could not list the timesheets', () => listTimesheets(args))
	});
}

function registerTimesheetTool(server: McpServer): void {
	registerReadTool<{ id: string }>(server, {
		name: 'timesheets_get',
		description:
			'One timesheet, by id: its status, period, hours, employee and the reason given when it was denied. ' +
			'Reads GET /timesheet/:id under CAN_APPROVE_TIMESHEET; changes nothing.',
		schema: {
			id: z.string().uuid().describe('The timesheet, for example the id timesheets_list answers')
		},
		metadata: { ...TIMESHEETS, route: TIMESHEET },
		read: ({ id }) => explained('Could not read the timesheet', () => apiClient.get(`${TIMESHEETS_PATH}/${id}`))
	});
}

/** Registers the timesheet tools: each reads an existing timesheet route as the signed-in user. */
export function registerTimesheetTools(server: McpServer): void {
	registerTimesheetListTool(server);
	registerTimesheetTool(server);
}
