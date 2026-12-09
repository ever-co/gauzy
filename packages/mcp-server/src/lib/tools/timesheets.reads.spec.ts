/**
 * The timesheet tools read the timesheet routes as the signed-in user: `timesheets_list` the timesheets of a date range
 * (filtered by status or employee, a page at a time) and `timesheets_get` one by id. They are a group of their own, off
 * unless `GAUZY_MCP_TOOLS_TIMESHEETS` is exactly `true`, so no deployment gains a tool by upgrading.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { authManager } from '../common/auth-manager';
import { endOfRange, isCalendarDate, registerTimesheetTools, TIMESHEETS_TOOL_GROUP } from './timesheets';
import { isToolGroupEnabled, OPT_IN_TOOL_GROUPS, toolGroupSwitch } from './tool-groups';
import { declaredToolMetadata } from './tool-metadata';

const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const TENANT = '00000000-0000-4000-8000-000000000001';
const EMPLOYEE = '00000000-0000-4000-8000-000000000020';
const TIMESHEET = '00000000-0000-4000-8000-000000000050';

type ToolCallback = (args: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }> }>;
type RegisteredTool = { inputSchema: z.ZodTypeAny; annotations: { readOnlyHint?: boolean }; callback: ToolCallback };
type RegisterConfig = { inputSchema: z.ZodTypeAny; annotations: RegisteredTool['annotations'] };

/** The timesheet tools, by name, as a server would be handed their schemas and callbacks. */
function timesheetTools(): Map<string, RegisteredTool> {
	const tools = new Map<string, RegisteredTool>();
	const server = {
		registerTool: (name: string, config: RegisterConfig, callback: ToolCallback) =>
			tools.set(name, { inputSchema: config.inputSchema, annotations: config.annotations, callback })
	};
	registerTimesheetTools(server as never);
	return tools;
}

/** Calls a tool with the arguments its schema parses them to, as the server does, and reads its answer. */
async function call(name: string, args: Record<string, unknown>) {
	const tool = timesheetTools().get(name) as RegisteredTool;
	const result = await tool.callback(tool.inputSchema.parse(args) as Record<string, unknown>);
	return JSON.parse(result.content[0].text);
}

const rows = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `timesheet-${index + 1}` }));

describe('the timesheet tools', () => {
	beforeEach(() => {
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ organizationId: ORGANIZATION, tenantId: TENANT });
	});

	afterEach(() => jest.restoreAllMocks());

	describe('timesheets_list', () => {
		it('asks the list route for the organization alone when no filter is given', async () => {
			const get = jest.spyOn(apiClient, 'get').mockResolvedValue(rows(2) as never);

			const answer = await call('timesheets_list', {});

			expect(get).toHaveBeenCalledWith('/api/timesheet', {
				params: { organizationId: ORGANIZATION, tenantId: TENANT }
			});
			expect(answer).toEqual({ items: rows(2), total: 2 });
		});

		it('sends the dates, statuses and employees it is given as the route reads them', async () => {
			const get = jest.spyOn(apiClient, 'get').mockResolvedValue([] as never);

			await call('timesheets_list', {
				startDate: '2026-03-01',
				endDate: '2026-03-31T23:59:59Z',
				status: ['PENDING', 'IN REVIEW'],
				employeeIds: [EMPLOYEE]
			});

			expect(get).toHaveBeenCalledWith('/api/timesheet', {
				params: {
					organizationId: ORGANIZATION,
					tenantId: TENANT,
					startDate: '2026-03-01',
					endDate: '2026-03-31T23:59:59Z',
					status: ['PENDING', 'IN REVIEW'],
					employeeIds: [EMPLOYEE]
				}
			});
		});

		it('includes the whole last day of a range that ends on a date, which the route reads as the start of that day', async () => {
			const get = jest.spyOn(apiClient, 'get').mockResolvedValue([] as never);

			await call('timesheets_list', { startDate: '2026-03-01', endDate: '2026-03-31' });
			await call('timesheets_list', { startDate: '2026-03-31', endDate: '2026-03-31' });

			const sent = get.mock.calls.map(([, config]) => (config as { params: Record<string, string> }).params);
			expect(sent[0].startDate).toBe('2026-03-01');
			expect(sent[0].endDate).toBe('2026-03-31T23:59:59.999Z');
			expect(sent[1].endDate).toBe('2026-03-31T23:59:59.999Z');
		});

		it('keeps an end that names a time as it is', () => {
			expect(endOfRange('2026-03-31T10:00:00+02:00')).toBe('2026-03-31T10:00:00+02:00');
			expect(endOfRange('2026-03-31T23:59:59Z')).toBe('2026-03-31T23:59:59Z');
			expect(endOfRange('2026-03-31')).toBe('2026-03-31T23:59:59.999Z');
		});

		it('takes a start later in the day than the date-only end of the same day', async () => {
			jest.spyOn(apiClient, 'get').mockResolvedValue([] as never);

			await expect(
				call('timesheets_list', { startDate: '2026-03-31T10:00:00Z', endDate: '2026-03-31' })
			).resolves.toEqual({ items: [], total: 0 });
		});

		it('refuses a day the calendar does not have, which a lenient parser would roll over', () => {
			expect(isCalendarDate('2026-02-28')).toBe(true);
			expect(isCalendarDate('2028-02-29')).toBe(true);
			expect(isCalendarDate('2026-02-29')).toBe(false);
			expect(isCalendarDate('2026-02-30')).toBe(false);
			expect(isCalendarDate('2026-04-31')).toBe(false);
			expect(isCalendarDate('2026-00-10')).toBe(false);
			expect(isCalendarDate('2026-03-31T25:00:00Z')).toBe(false);
			const { inputSchema } = timesheetTools().get('timesheets_list') as RegisteredTool;
			expect(inputSchema.safeParse({ endDate: '2026-02-30' }).success).toBe(false);
			expect(inputSchema.safeParse({ startDate: '2026-02-29' }).success).toBe(false);
		});

		it('leaves an empty status or employee list out of the query, as no filter', async () => {
			const get = jest.spyOn(apiClient, 'get').mockResolvedValue([] as never);

			await call('timesheets_list', { status: [], employeeIds: [] });

			expect(get).toHaveBeenCalledWith('/api/timesheet', {
				params: { organizationId: ORGANIZATION, tenantId: TENANT }
			});
		});

		it('pages the answer: 20 a page unless asked otherwise, the total counting every timesheet', async () => {
			jest.spyOn(apiClient, 'get').mockResolvedValue(rows(45) as never);

			const first = await call('timesheets_list', {});
			const last = await call('timesheets_list', { page: 3, limit: 20 });
			const small = await call('timesheets_list', { page: 2, limit: 10 });

			expect(first.items).toHaveLength(20);
			expect(first.total).toBe(45);
			expect(last.items).toEqual(rows(45).slice(40));
			expect(small.items).toEqual(rows(45).slice(10, 20));
		});

		it('answers an empty page, not an error, when the route answers something that is not a list', async () => {
			jest.spyOn(apiClient, 'get').mockResolvedValue(undefined as never);

			expect(await call('timesheets_list', {})).toEqual({ items: [], total: 0 });
		});

		it('refuses a range that ends before it starts, before any call', async () => {
			const get = jest.spyOn(apiClient, 'get').mockResolvedValue([] as never);

			await expect(call('timesheets_list', { startDate: '2026-04-01', endDate: '2026-03-01' })).rejects.toThrow(
				'startDate must be before endDate'
			);
			expect(get).not.toHaveBeenCalled();
		});

		it('refuses a range of one instant, which the route refuses as a start not before its end', async () => {
			const get = jest.spyOn(apiClient, 'get').mockResolvedValue([] as never);
			const instant = '2026-03-31T10:00:00Z';

			await expect(call('timesheets_list', { startDate: instant, endDate: instant })).rejects.toThrow(
				'startDate must be before endDate'
			);
			expect(get).not.toHaveBeenCalled();
		});

		it('sends a one-day range whose start is strictly before its end, as the route requires', async () => {
			const get = jest.spyOn(apiClient, 'get').mockResolvedValue([] as never);

			await call('timesheets_list', { startDate: '2026-03-31', endDate: '2026-03-31' });

			const { startDate, endDate } = (get.mock.calls[0][1] as { params: Record<string, string> }).params;
			expect(Date.parse(startDate)).toBeLessThan(Date.parse(endDate));
		});

		describe('a range with one end', () => {
			beforeEach(() => jest.useFakeTimers({ now: new Date('2026-03-15T12:00:00Z'), doNotFake: ['nextTick'] }));
			afterEach(() => jest.useRealTimers());

			const sentRange = (get: jest.SpyInstance) => {
				const { startDate, endDate } = (get.mock.calls[0][1] as { params: Record<string, string> }).params;
				return { startDate, endDate };
			};

			it('sends a lone start with the end of this month, never alone', async () => {
				const get = jest.spyOn(apiClient, 'get').mockResolvedValue([] as never);

				await call('timesheets_list', { startDate: '2026-02-01' });

				expect(sentRange(get)).toEqual({ startDate: '2026-02-01', endDate: '2026-03-31T23:59:59.999Z' });
			});

			it('sends a lone end with the start of this month, never alone', async () => {
				const get = jest.spyOn(apiClient, 'get').mockResolvedValue([] as never);

				await call('timesheets_list', { endDate: '2026-03-20' });

				expect(sentRange(get)).toEqual({ startDate: '2026-03-01T00:00:00.000Z', endDate: '2026-03-20T23:59:59.999Z' });
			});

			it('refuses a lone start after this month and a lone end before it, before any call', async () => {
				const get = jest.spyOn(apiClient, 'get').mockResolvedValue([] as never);

				await expect(call('timesheets_list', { startDate: '2026-04-02' })).rejects.toThrow(
					'startDate must be before endDate'
				);
				await expect(call('timesheets_list', { endDate: '2026-02-10' })).rejects.toThrow(
					'startDate must be before endDate'
				);
				expect(get).not.toHaveBeenCalled();
			});
		});

		it('needs an organization, and says so before any call', async () => {
			jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({} as never);
			const get = jest.spyOn(apiClient, 'get').mockResolvedValue([] as never);

			await expect(call('timesheets_list', {})).rejects.toThrow('Organization ID not available');
			expect(get).not.toHaveBeenCalled();
		});

		it('names what failed, with the reason and nothing of the request', async () => {
			jest.spyOn(apiClient, 'get').mockRejectedValue(new Error('Request failed with status code 403'));

			await expect(call('timesheets_list', {})).rejects.toThrow(
				/^Could not list the timesheets: .*403/
			);
		});

		it('bounds every number and list it takes, and takes only real dates and statuses', () => {
			const { inputSchema } = timesheetTools().get('timesheets_list') as RegisteredTool;
			const accepts = (args: Record<string, unknown>) => inputSchema.safeParse(args).success;

			expect(accepts({})).toBe(true);
			expect(accepts({ page: 1, limit: 100 })).toBe(true);
			expect(accepts({ page: 0 })).toBe(false);
			expect(accepts({ page: 1.5 })).toBe(false);
			expect(accepts({ limit: 0 })).toBe(false);
			expect(accepts({ limit: 101 })).toBe(false);
			expect(accepts({ startDate: '2026-03-01', endDate: '2026-03-31T10:00:00+02:00' })).toBe(true);
			expect(accepts({ startDate: 'last month' })).toBe(false);
			expect(accepts({ startDate: '2026-13-45' })).toBe(false);
			expect(accepts({ status: ['APPROVED', 'DENIED', 'DRAFT'] })).toBe(true);
			expect(accepts({ status: ['SUBMITTED'] })).toBe(false);
			expect(accepts({ employeeIds: [EMPLOYEE] })).toBe(true);
			expect(accepts({ employeeIds: ['everyone'] })).toBe(false);
			// The API's query parser turns a list of more than 20 into an object, which the route refuses.
			expect(accepts({ employeeIds: Array.from({ length: 20 }, () => EMPLOYEE) })).toBe(true);
			expect(accepts({ employeeIds: Array.from({ length: 21 }, () => EMPLOYEE) })).toBe(false);
		});
	});

	describe('timesheets_get', () => {
		it('reads the timesheet by its id', async () => {
			const get = jest.spyOn(apiClient, 'get').mockResolvedValue({ id: TIMESHEET, status: 'PENDING' } as never);

			const answer = await call('timesheets_get', { id: TIMESHEET });

			expect(get).toHaveBeenCalledWith(`/api/timesheet/${TIMESHEET}`);
			expect(answer).toEqual({ id: TIMESHEET, status: 'PENDING' });
		});

		it('takes a UUID, nothing else that would fill a route word such as count', () => {
			const { inputSchema } = timesheetTools().get('timesheets_get') as RegisteredTool;

			expect(inputSchema.safeParse({ id: TIMESHEET }).success).toBe(true);
			expect(inputSchema.safeParse({ id: 'count' }).success).toBe(false);
			expect(inputSchema.safeParse({}).success).toBe(false);
		});

		it('names what failed', async () => {
			jest.spyOn(apiClient, 'get').mockRejectedValue(new Error('Request failed with status code 404'));

			await expect(call('timesheets_get', { id: TIMESHEET })).rejects.toThrow(
				/^Could not read the timesheet: .*404/
			);
		});
	});

	describe('as a group', () => {
		it('registers two tools, both declared as reading, in the timesheets group', () => {
			const tools = timesheetTools();

			expect([...tools.keys()].sort()).toEqual(['timesheets_get', 'timesheets_list']);
			for (const name of tools.keys()) {
				const metadata = declaredToolMetadata(name);
				expect(metadata?.group).toBe('timesheets');
				expect(metadata?.writes).toBe(false);
				expect(metadata?.permissions).toEqual(['CAN_APPROVE_TIMESHEET']);
				expect(tools.get(name)?.annotations.readOnlyHint).toBe(true);
			}
		});

		it('is off by default and switched on by exactly GAUZY_MCP_TOOLS_TIMESHEETS=true', () => {
			expect(OPT_IN_TOOL_GROUPS.map((group) => group.key)).toContain('timesheets');
			expect(toolGroupSwitch(TIMESHEETS_TOOL_GROUP.key)).toBe('GAUZY_MCP_TOOLS_TIMESHEETS');
			expect(isToolGroupEnabled(TIMESHEETS_TOOL_GROUP, {})).toBe(false);
			expect(isToolGroupEnabled(TIMESHEETS_TOOL_GROUP, { GAUZY_MCP_TOOLS_TIMESHEETS: 'TRUE' })).toBe(false);
			expect(isToolGroupEnabled(TIMESHEETS_TOOL_GROUP, { GAUZY_MCP_TOOLS_TIMESHEETS: 'true' })).toBe(true);
		});
	});
});
