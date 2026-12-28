/**
 * The tools of the pay-run register: each reads the payroll run route it declares, as the signed-in user and in the
 * organization the user is signed in to, and writes nothing. They are a group of their own, off unless
 * `GAUZY_MCP_TOOLS_PAYROLL` is exactly `true`, so no deployment gains a tool by upgrading.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Logger } from '@nestjs/common';
import { apiClient } from '../common/api-client';
import { authManager } from '../common/auth-manager';
import { createMcpServer } from '../mcp-server';
import { registerPayrollProcessingTools } from './payroll-processing';
import { TOOL_HINTS } from './tool-hints';
import { declaredToolMetadata } from './tool-metadata';

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const RUN = '00000000-0000-4000-8000-000000000010';
const EMPLOYEE = '00000000-0000-4000-8000-000000000020';

const PAYROLL_TOOLS = ['payroll_register_run_get', 'payroll_register_runs_list', 'payroll_register_summary'];

const SCOPE = { params: { organizationId: ORGANIZATION } };

type CallAnswer = { isError?: boolean; content: Array<{ type: string; text: string }> };
type InputProperty = { type?: string; format?: string; enum?: string[]; minimum?: number; maximum?: number };
type InputSchema = { properties?: Record<string, InputProperty>; required?: string[] };

const parsed = (answer: CallAnswer) => JSON.parse(answer.content[0].text);

/** The monthly run of Acme for January, with one line. */
const acmeRun = {
	id: RUN,
	periodStart: '2026-01-01',
	periodEnd: '2026-01-31',
	payDate: '2026-01-31',
	frequency: 'MONTHLY',
	status: 'PAID',
	currency: 'EUR',
	totalGross: 4200,
	totalDeductions: 1200.5,
	totalNet: 2999.5,
	items: [{ id: 'line-1', employeeId: EMPLOYEE, type: 'BASIC_SALARY', category: 'EARNING', amount: 4200 }]
};
const acmeSummary = [
	{ employeeId: EMPLOYEE, grossPay: 4200, totalDeductions: 1200.5, netPay: 2999.5, currency: 'EUR' }
];
const acmeTotals = [
	{ currency: 'EUR', totalRuns: 3, totalEmployeesPaid: 1, totalGrossPaid: 12600, totalNetPaid: 8998.5 },
	{ currency: 'USD', totalRuns: 1, totalEmployeesPaid: 2, totalGrossPaid: 9000, totalNetPaid: 7000 }
];

/** An answer of the API for each path these specs read. */
function answerFor(path: string): unknown {
	if (path === '/api/payroll-run') {
		return { items: [{ id: RUN, status: 'PAID' }], total: 45 };
	}
	if (path === `/api/payroll-run/${RUN}`) {
		return acmeRun;
	}
	if (path === `/api/payroll-run/${RUN}/summary`) {
		return acmeSummary;
	}
	if (path === '/api/payroll-run/statistics') {
		return acmeTotals;
	}
	throw new Error(`No answer for ${path}`);
}

/** A refusal as the HTTP client throws it: the request it sent, with the caller's token, and the API's answer. */
function refusalOf(status: number, message: string): Error {
	return Object.assign(new Error(`Request failed with status code ${status}`), {
		config: { headers: { Authorization: 'Bearer marie-secret-token' } },
		response: { status, data: { message } }
	});
}

/** A write no spec expects: refused, so it never reaches the HTTP client while the spec reports the call. */
const unexpectedWrite = () => Promise.reject(new Error('An unexpected write reached the API client'));

describe('the tools of the pay-run register', () => {
	let server: McpServer;
	let client: Client;
	let get: jest.SpyInstance;
	let writes: jest.SpyInstance[];

	const call = async (name: string, args: Record<string, unknown> = {}) =>
		(await client.callTool({ name, arguments: args })) as CallAnswer;

	const inputOf = async (name: string) => {
		const { tools } = await client.listTools();
		return tools.find((tool) => tool.name === name)?.inputSchema as InputSchema;
	};

	beforeEach(async () => {
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: ORGANIZATION });
		get = jest.spyOn(apiClient, 'get').mockImplementation(async (path: string) => answerFor(path) as never);
		writes = [
			jest.spyOn(apiClient, 'post').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'put').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'patch').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'delete').mockImplementation(unexpectedWrite)
		];
		server = new McpServer({ name: 'payroll-register-spec', version: '0.0.0' }, { capabilities: { tools: {} } });
		registerPayrollProcessingTools(server);
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		client = new Client({ name: 'Acme assistant', version: '0.0.0' });
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	});

	afterEach(async () => {
		try {
			for (const write of writes) {
				expect(write).not.toHaveBeenCalled();
			}
		} finally {
			await Promise.allSettled([client.close(), server.close()]);
			jest.restoreAllMocks();
		}
	});

	it('are listed with read-only hints and declare their route and permission, and no feature code', async () => {
		const { tools } = await client.listTools();
		const declared = {
			group: 'payroll',
			permissions: ['ORG_PAYROLL_VIEW'],
			privateArguments: true,
			writes: false,
			preview: 'none',
			derivedEffects: false,
			legacy: false
		};

		expect(tools.map((tool) => tool.name).sort()).toEqual(PAYROLL_TOOLS);
		expect(tools.map((tool) => tool.annotations)).toEqual(PAYROLL_TOOLS.map(() => TOOL_HINTS.readOnly));
		expect(declaredToolMetadata('payroll_register_runs_list')).toEqual({
			...declared,
			route: { method: 'GET', path: '/api/payroll-run' }
		});
		expect(declaredToolMetadata('payroll_register_run_get')).toEqual({
			...declared,
			route: { method: 'GET', path: '/api/payroll-run/:id' }
		});
		expect(declaredToolMetadata('payroll_register_summary')).toEqual({
			...declared,
			route: { method: 'GET', path: '/api/payroll-run/:id/summary' },
			reads: [{ method: 'GET', path: '/api/payroll-run/statistics' }]
		});
	});

	describe('their input schemas', () => {
		it('offer the statuses, frequencies, days and page the list route takes, all optional', async () => {
			const { properties = {}, required } = await inputOf('payroll_register_runs_list');

			expect(Object.keys(properties).sort()).toEqual([
				'frequency',
				'limit',
				'page',
				'periodEnd',
				'periodStart',
				'status'
			]);
			expect(required ?? []).toEqual([]);
			expect(properties.status.enum).toEqual([
				'DRAFT',
				'PENDING_APPROVAL',
				'APPROVED',
				'PROCESSING',
				'PAID',
				'CANCELLED'
			]);
			expect(properties.frequency.enum).toEqual([
				'WEEKLY',
				'BI_WEEKLY',
				'SEMI_MONTHLY',
				'MONTHLY',
				'QUARTERLY',
				'ANNUALLY'
			]);
			expect(properties.periodStart.format).toBe('date');
			expect(properties.periodEnd.format).toBe('date');
			expect(properties.page).toEqual(expect.objectContaining({ type: 'integer', minimum: 1 }));
			expect(properties.limit).toEqual(expect.objectContaining({ type: 'integer', minimum: 1, maximum: 100 }));
		});

		it('need a run to read one, and leave it optional for the summary', async () => {
			const get = await inputOf('payroll_register_run_get');
			const summary = await inputOf('payroll_register_summary');

			expect(Object.keys(get.properties ?? {})).toEqual(['payrollRunId']);
			expect(get.required).toEqual(['payrollRunId']);
			expect(get.properties?.payrollRunId.format).toBe('uuid');
			expect(Object.keys(summary.properties ?? {})).toEqual(['payrollRunId']);
			expect(summary.required ?? []).toEqual([]);
			expect(summary.properties?.payrollRunId.format).toBe('uuid');
		});

		it.each([
			['payroll_register_runs_list', { status: 'SETTLED' }],
			['payroll_register_runs_list', { frequency: 'DAILY' }],
			['payroll_register_runs_list', { periodStart: 'last month' }],
			['payroll_register_runs_list', { periodStart: '2026-02-30' }],
			['payroll_register_runs_list', { periodEnd: '2026-03-31T10:00:00Z' }],
			['payroll_register_runs_list', { page: 0 }],
			['payroll_register_runs_list', { limit: 101 }],
			['payroll_register_run_get', {}],
			['payroll_register_run_get', { payrollRunId: 'statistics' }],
			['payroll_register_summary', { payrollRunId: 'january' }]
		])('refuse %s with %j, before any call to the API', async (name, args) => {
			const answer = await call(name, args);

			expect(answer.isError).toBe(true);
			expect(get).not.toHaveBeenCalled();
		});
	});

	describe('payroll_register_runs_list', () => {
		it('reads the first page of the organization the user is signed in to, with the next page', async () => {
			const answer = await call('payroll_register_runs_list');

			expect(get).toHaveBeenCalledTimes(1);
			expect(get).toHaveBeenCalledWith('/api/payroll-run', {
				params: { organizationId: ORGANIZATION, page: 1, limit: 20 }
			});
			expect(parsed(answer)).toEqual({
				items: [{ id: RUN, status: 'PAID' }],
				total: 45,
				page: 1,
				limit: 20,
				nextPage: 2
			});
		});

		it('sends the status, frequency, period and page as the plain query members the route reads', async () => {
			const answer = await call('payroll_register_runs_list', {
				status: 'PENDING_APPROVAL',
				frequency: 'MONTHLY',
				periodStart: '2026-01-01',
				periodEnd: '2026-03-31',
				page: 5,
				limit: 10
			});

			expect(get).toHaveBeenCalledWith('/api/payroll-run', {
				params: {
					organizationId: ORGANIZATION,
					status: 'PENDING_APPROVAL',
					frequency: 'MONTHLY',
					periodStart: '2026-01-01',
					periodEnd: '2026-03-31',
					page: 5,
					limit: 10
				}
			});
			expect(parsed(answer).nextPage).toBeNull();
		});

		it('takes a period of one day and a period with one end', async () => {
			await call('payroll_register_runs_list', { periodStart: '2026-01-01', periodEnd: '2026-01-01' });
			await call('payroll_register_runs_list', { periodEnd: '2026-03-31' });

			const sent = get.mock.calls.map(([, config]) => (config as { params: Record<string, unknown> }).params);
			expect(sent[0]).toEqual(expect.objectContaining({ periodStart: '2026-01-01', periodEnd: '2026-01-01' }));
			expect(sent[1].periodStart).toBeUndefined();
			expect(sent[1].periodEnd).toBe('2026-03-31');
		});

		it('refuses a period that ends before it starts rather than answer that no run matches', async () => {
			const answer = await call('payroll_register_runs_list', {
				periodStart: '2026-04-01',
				periodEnd: '2026-03-31'
			});

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain(
				'periodStart (2026-04-01) must not be after periodEnd (2026-03-31)'
			);
			expect(get).not.toHaveBeenCalled();
		});
	});

	describe('payroll_register_run_get', () => {
		it('reads the run with its lines, in the organization the user is signed in to', async () => {
			const answer = await call('payroll_register_run_get', { payrollRunId: RUN });

			expect(get).toHaveBeenCalledTimes(1);
			expect(get).toHaveBeenCalledWith(`/api/payroll-run/${RUN}`, SCOPE);
			expect(parsed(answer)).toEqual(acmeRun);
		});

		it("answers a refusal with the API's reason only, never the request or its token", async () => {
			get.mockRejectedValueOnce(refusalOf(404, 'The payroll run was not found'));

			const answer = await call('payroll_register_run_get', { payrollRunId: RUN });

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain('Could not read the pay run');
			expect(answer.content[0].text).toContain('The payroll run was not found');
			expect(answer.content[0].text).not.toContain('marie-secret-token');
		});
	});

	describe('payroll_register_summary', () => {
		it('reads what each employee of one run is paid', async () => {
			const answer = await call('payroll_register_summary', { payrollRunId: RUN });

			expect(get).toHaveBeenCalledTimes(1);
			expect(get).toHaveBeenCalledWith(`/api/payroll-run/${RUN}/summary`, SCOPE);
			expect(parsed(answer)).toEqual({ payrollRunId: RUN, employees: acmeSummary });
		});

		it('reads the totals of every paid run, by currency, when no run is given', async () => {
			const answer = await call('payroll_register_summary');

			expect(get).toHaveBeenCalledTimes(1);
			expect(get).toHaveBeenCalledWith('/api/payroll-run/statistics', SCOPE);
			expect(parsed(answer)).toEqual({ paidRunsByCurrency: acmeTotals });
		});

		it('names what failed', async () => {
			get.mockRejectedValueOnce(refusalOf(403, 'You are not a member of this organization'));

			const answer = await call('payroll_register_summary');

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain('Could not summarize the payroll register');
			expect(answer.content[0].text).toContain('You are not a member of this organization');
		});
	});

	it.each([
		['payroll_register_runs_list', {}],
		['payroll_register_run_get', { payrollRunId: RUN }],
		['payroll_register_summary', { payrollRunId: RUN }],
		['payroll_register_summary', {}]
	])('%s with %j needs an organization, and says so before any call', async (name, args) => {
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT });

		const answer = await call(name, args);

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('Organization ID not available');
		expect(get).not.toHaveBeenCalled();
	});
});

describe('the log of a server with the payroll group switched on', () => {
	const saved = { ...process.env };

	afterEach(() => {
		process.env = { ...saved };
		jest.restoreAllMocks();
	});

	it('names the arguments of a call and never what people are paid', async () => {
		process.env = { ...saved, GAUZY_MCP_TOOLS_PAYROLL: 'true' };
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: ORGANIZATION });
		jest.spyOn(apiClient, 'get').mockImplementation(async (path: string) => answerFor(path) as never);
		const debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
		const { server } = createMcpServer();

		const answer = await (
			server as unknown as { invokeTool: (name: string, args: Record<string, unknown>) => Promise<CallAnswer> }
		).invokeTool('payroll_register_summary', { payrollRunId: RUN });
		const logged = JSON.stringify(debug.mock.calls);

		expect(parsed(answer).employees).toEqual(acmeSummary);
		expect(logged).toContain('payroll_register_summary');
		expect(logged).toContain('payrollRunId');
		expect(logged).not.toContain('2999.5');
		expect(logged).not.toContain(EMPLOYEE);
	});
});
