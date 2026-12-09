/**
 * `simulate_price_list` reads the price list simulation the API serves today, `POST /price-lists/:id/simulate`: a dry
 * run of the list against a context, which writes nothing. It sends only the fields the route's DTO declares, takes no
 * tenant or organization (the API reads them from the signed-in user) and answers what the route answers.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { registerPricingTools } from './pricing';
import { TOOL_HINTS } from './tool-hints';
import { declaredToolMetadata } from './tool-metadata';

const PRICE_LIST = '00000000-0000-4000-8000-000000000401';
const VARIANT = '00000000-0000-4000-8000-000000000411';
const OTHER_VARIANT = '00000000-0000-4000-8000-000000000412';
const CUSTOMER = '00000000-0000-4000-8000-000000000421';
const GROUP = '00000000-0000-4000-8000-000000000431';

type ToolCallback = (args: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }> }>;
type RegisteredTool = { inputSchema: z.ZodType<Record<string, unknown>>; annotations: unknown; callback: ToolCallback };
type RegisterConfig = { inputSchema: RegisteredTool['inputSchema']; annotations: unknown };

/** The pricing tools as the server registers them. */
function registeredPricingTools(): Map<string, RegisteredTool> {
	const tools = new Map<string, RegisteredTool>();
	const server = {
		registerTool: (name: string, config: RegisterConfig, callback: ToolCallback) =>
			tools.set(name, { inputSchema: config.inputSchema, annotations: config.annotations, callback })
	};
	registerPricingTools(server as never);
	return tools;
}

const simulateTool = () => registeredPricingTools().get('simulate_price_list') as RegisteredTool;

/** Calls `simulate_price_list` with the arguments its schema parses them to, as the server does, and reads its answer. */
async function simulate(args: Record<string, unknown>) {
	const tool = simulateTool();
	const result = await tool.callback(tool.inputSchema.parse(args));
	return JSON.parse(result.content[0].text);
}

const ACME_BASKET = { priceListId: PRICE_LIST, variantIds: [VARIANT], currency: 'EUR' };

/** One resolution, as the route answers it for a variant the list prices. */
const RESOLVED = {
	variantId: VARIANT,
	priceListId: PRICE_LIST,
	currency: 'EUR',
	amount: '19.900000',
	taxInclusive: false,
	source: 'PRICE_LIST',
	matchedRules: [],
	explain: 'The draft list Acme winter prices sets 19.90 EUR.'
};

describe('simulate_price_list', () => {
	let writes: jest.SpyInstance[];

	beforeEach(() => {
		writes = [jest.spyOn(apiClient, 'put'), jest.spyOn(apiClient, 'patch'), jest.spyOn(apiClient, 'delete')];
	});

	afterEach(() => {
		for (const write of writes) {
			expect(write).not.toHaveBeenCalled();
		}
		jest.restoreAllMocks();
	});

	describe('its input schema', () => {
		const accepts = (args: Record<string, unknown>) => simulateTool().inputSchema.safeParse(args).success;

		it('takes the list, the variants and the currency', () => {
			expect(accepts(ACME_BASKET)).toBe(true);
			expect(accepts({ variantIds: [VARIANT], currency: 'EUR' })).toBe(false);
			expect(accepts({ priceListId: PRICE_LIST, currency: 'EUR' })).toBe(false);
			expect(accepts({ priceListId: PRICE_LIST, variantIds: [VARIANT] })).toBe(false);
		});

		it('refuses an id that is not a uuid, no variant, more than 100, and a currency not of 3 letters', () => {
			const hundredAndOne = Array.from({ length: 101 }, () => VARIANT);

			expect(accepts({ ...ACME_BASKET, priceListId: 'acme-winter' })).toBe(false);
			expect(accepts({ ...ACME_BASKET, variantIds: ['acme-mug'] })).toBe(false);
			expect(accepts({ ...ACME_BASKET, variantIds: [] })).toBe(false);
			expect(accepts({ ...ACME_BASKET, variantIds: hundredAndOne })).toBe(false);
			expect(accepts({ ...ACME_BASKET, currency: 'EURO' })).toBe(false);
		});

		it('takes at most 100 customer groups, each a uuid', () => {
			const groups = (count: number) => Array.from({ length: count }, () => GROUP);

			expect(accepts({ ...ACME_BASKET, customerGroupIds: groups(100) })).toBe(true);
			expect(accepts({ ...ACME_BASKET, customerGroupIds: groups(101) })).toBe(false);
			expect(accepts({ ...ACME_BASKET, customerGroupIds: ['acme-wholesale'] })).toBe(false);
		});

		it('takes the quantity as an exact decimal string and the date with its offset', () => {
			expect(accepts({ ...ACME_BASKET, quantity: '2.5', date: '2026-12-24T09:00:00+01:00' })).toBe(true);
			expect(accepts({ ...ACME_BASKET, quantity: 2 })).toBe(false);
			expect(accepts({ ...ACME_BASKET, quantity: '-1' })).toBe(false);
			expect(accepts({ ...ACME_BASKET, date: '24/12/2026' })).toBe(false);
		});

		it('has no tenant or organization input', () => {
			const shape = Object.keys((simulateTool().inputSchema as unknown as z.ZodObject<z.ZodRawShape>).shape);

			expect(shape).not.toContain('tenantId');
			expect(shape).not.toContain('organizationId');
		});
	});

	it('posts the context to the simulation of the list and answers its resolutions', async () => {
		const post = jest.spyOn(apiClient, 'post').mockResolvedValue([RESOLVED] as never);

		const answer = await simulate({
			...ACME_BASKET,
			variantIds: [VARIANT, OTHER_VARIANT],
			quantity: '3',
			date: '2026-12-24T09:00:00Z',
			customerId: CUSTOMER,
			customerGroupIds: [GROUP]
		});

		expect(answer).toEqual([RESOLVED]);
		expect(post).toHaveBeenCalledTimes(1);
		expect(post).toHaveBeenCalledWith(`/api/price-lists/${PRICE_LIST}/simulate`, {
			variantIds: [VARIANT, OTHER_VARIANT],
			currency: 'EUR',
			quantity: '3',
			date: '2026-12-24T09:00:00Z',
			channelId: undefined,
			regionId: undefined,
			customerId: CUSTOMER,
			customerGroupIds: [GROUP]
		});
	});

	it('sends no list id, tenant or organization in the body', async () => {
		const post = jest.spyOn(apiClient, 'post').mockResolvedValue([] as never);

		await simulate(ACME_BASKET);

		const body = post.mock.calls[0][1] as Record<string, unknown>;
		expect(Object.keys(body)).not.toEqual(expect.arrayContaining(['priceListId']));
		expect(body).not.toHaveProperty('tenantId');
		expect(body).not.toHaveProperty('organizationId');
	});

	it("answers a refusal with the API's reason, and keeps the HTTP error and the token out of it", async () => {
		const refusal = Object.assign(new Error('Request failed with status code 404'), {
			response: { status: 404, data: { message: 'Not Found' } },
			config: { headers: { Authorization: 'Bearer token-of-marie' } }
		});
		jest.spyOn(apiClient, 'post').mockRejectedValue(refusal);

		const thrown: unknown = await simulate(ACME_BASKET).catch((error: unknown) => error);

		expect(thrown).toBeInstanceOf(Error);
		expect((thrown as Error).message).toBe(
			'Could not simulate the price list: Request failed with status code 404: Not Found'
		);
		expect((thrown as { cause?: unknown }).cause).toBeUndefined();
		expect(JSON.stringify(thrown, Object.getOwnPropertyNames(thrown))).not.toContain('token-of-marie');
	});

	it('declares its group, route, permission and feature code, and reads only', () => {
		expect(simulateTool().annotations).toEqual(TOOL_HINTS.readOnly);
		expect(declaredToolMetadata('simulate_price_list')).toEqual({
			group: 'pricing',
			feature: 'FEATURE_PRICING',
			permissions: ['PRICE_LISTS_SIMULATE'],
			route: { method: 'POST', path: '/api/price-lists/:id/simulate' },
			writes: false,
			preview: 'none',
			derivedEffects: false,
			legacy: false
		});
	});
});
