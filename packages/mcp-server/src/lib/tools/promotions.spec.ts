/**
 * The promotion tools read the promotion, coupon and gift card routes the API serves today, as the signed-in user:
 * `list_promotions` the pagination of `/promotions`, `validate_coupon` `POST /coupons/validate` (which uses nothing
 * up) and `get_gift_card_balance` `POST /gift-cards/balance`, which takes the code and the PIN in its body rather than
 * in the URL. None takes a tenant or an organization: the routes read them from the signed-in user and find nothing
 * outside them.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { authManager } from '../common/auth-manager';
import { registerPromotionTools } from './promotions';
import { TOOL_HINTS } from './tool-hints';
import { declaredToolMetadata, hasPrivateArguments } from './tool-metadata';

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const CAMPAIGN = '00000000-0000-4000-8000-000000000501';
const PROMOTION = '00000000-0000-4000-8000-000000000511';
const COUPON = '00000000-0000-4000-8000-000000000521';
const CUSTOMER = '00000000-0000-4000-8000-000000000531';

const TOOL_NAMES = ['get_gift_card_balance', 'list_promotions', 'validate_coupon'];

type ToolCallback = (args: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }> }>;
type RegisteredTool = { inputSchema: z.ZodType<Record<string, unknown>>; annotations: unknown; callback: ToolCallback };
type RegisterConfig = { inputSchema: RegisteredTool['inputSchema']; annotations: unknown };

/** The promotion tools as the server registers them. */
function registeredPromotionTools(): Map<string, RegisteredTool> {
	const tools = new Map<string, RegisteredTool>();
	const server = {
		registerTool: (name: string, config: RegisterConfig, callback: ToolCallback) =>
			tools.set(name, { inputSchema: config.inputSchema, annotations: config.annotations, callback })
	};
	registerPromotionTools(server as never);
	return tools;
}

const toolNamed = (name: string) => registeredPromotionTools().get(name) as RegisteredTool;

const accepts = (name: string, args: Record<string, unknown>) => toolNamed(name).inputSchema.safeParse(args).success;

/** Calls a tool with the arguments its schema parses them to, as the server does, and reads its answer. */
async function call(name: string, args: Record<string, unknown>) {
	const tool = toolNamed(name);
	const result = await tool.callback(tool.inputSchema.parse(args));
	return JSON.parse(result.content[0].text);
}

/** An error as the HTTP client throws it for a refused request: its message, the API's answer and its request. */
const refused = (status: number, message: string) =>
	Object.assign(new Error(`Request failed with status code ${status}`), {
		response: { status, data: { message } },
		config: { headers: { Authorization: 'Bearer token-of-marie' } }
	});

const WINTER_SALE = { id: PROMOTION, title: 'Acme winter sale', type: 'STANDARD', status: 'ACTIVE' };

describe('the promotion tools', () => {
	let writes: jest.SpyInstance[];

	beforeEach(() => {
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: ORGANIZATION });
		writes = [jest.spyOn(apiClient, 'put'), jest.spyOn(apiClient, 'patch'), jest.spyOn(apiClient, 'delete')];
	});

	afterEach(() => {
		for (const write of writes) {
			expect(write).not.toHaveBeenCalled();
		}
		jest.restoreAllMocks();
	});

	it('read only, declare their route, permission and feature code, and keep the codes private', () => {
		const tools = registeredPromotionTools();

		expect([...tools.keys()].sort()).toEqual(TOOL_NAMES);
		expect(TOOL_NAMES.map((name) => tools.get(name)?.annotations)).toEqual([
			TOOL_HINTS.readOnly,
			TOOL_HINTS.readOnly,
			TOOL_HINTS.readOnly
		]);
		expect(declaredToolMetadata('list_promotions')).toEqual({
			group: 'promotions',
			feature: 'FEATURE_PROMOTION',
			permissions: ['PROMOTIONS_VIEW'],
			route: { method: 'GET', path: '/api/promotions/pagination' },
			writes: false,
			preview: 'none',
			derivedEffects: false,
			legacy: false
		});
		expect(declaredToolMetadata('validate_coupon')).toEqual(
			expect.objectContaining({
				group: 'promotions',
				feature: 'FEATURE_PROMOTION',
				permissions: ['COUPONS_VIEW'],
				route: { method: 'POST', path: '/api/coupons/validate' },
				writes: false
			})
		);
		expect(declaredToolMetadata('get_gift_card_balance')).toEqual(
			expect.objectContaining({
				group: 'promotions',
				feature: 'FEATURE_GIFT_CARDS',
				permissions: ['GIFT_CARDS_VIEW'],
				route: { method: 'POST', path: '/api/gift-cards/balance' },
				writes: false
			})
		);
		expect(hasPrivateArguments('get_gift_card_balance')).toBe(true);
		expect(hasPrivateArguments('validate_coupon')).toBe(true);
		expect(hasPrivateArguments('list_promotions')).toBe(false);
	});

	it('take no tenant or organization input', () => {
		const shapeOf = (name: string) =>
			Object.keys((toolNamed(name).inputSchema as unknown as z.ZodObject<z.ZodRawShape>).shape);
		const inputs = TOOL_NAMES.flatMap(shapeOf);

		expect(inputs).not.toContain('tenantId');
		expect(inputs).not.toContain('organizationId');
	});

	describe('list_promotions', () => {
		it('takes a known status and type, a campaign uuid, and a page of at most 100', () => {
			expect(accepts('list_promotions', {})).toBe(true);
			expect(accepts('list_promotions', { status: 'ACTIVE', type: 'BUY_GET', campaignId: CAMPAIGN })).toBe(true);
			expect(accepts('list_promotions', { status: 'LIVE' })).toBe(false);
			expect(accepts('list_promotions', { type: 'DISCOUNT' })).toBe(false);
			expect(accepts('list_promotions', { campaignId: 'acme-winter' })).toBe(false);
			expect(accepts('list_promotions', { page: 0 })).toBe(false);
			expect(accepts('list_promotions', { limit: 101 })).toBe(false);
		});

		it("reads a page of the organization's promotions by its filters, the page number as skip", async () => {
			const get = jest.spyOn(apiClient, 'get').mockResolvedValue({ items: [WINTER_SALE], total: 45 } as never);

			const answer = await call('list_promotions', { status: 'ACTIVE', campaignId: CAMPAIGN, page: 2 });

			expect(get).toHaveBeenCalledTimes(1);
			expect(get).toHaveBeenCalledWith('/api/promotions/pagination', {
				params: {
					where: {
						organizationId: ORGANIZATION,
						tenantId: TENANT,
						status: 'ACTIVE',
						type: undefined,
						campaignId: CAMPAIGN
					},
					take: 20,
					skip: 2
				}
			});
			expect(answer).toEqual({ items: [WINTER_SALE], total: 45, page: 2, limit: 20, nextPage: 3 });
		});

		it('answers no next page on the last page', async () => {
			jest.spyOn(apiClient, 'get').mockResolvedValue({ items: [WINTER_SALE], total: 1 } as never);

			expect((await call('list_promotions', {})).nextPage).toBeNull();
		});
	});

	describe('validate_coupon', () => {
		it('takes a code of 1 to 64 characters and a customer uuid', () => {
			expect(accepts('validate_coupon', { code: 'WINTER10', customerId: CUSTOMER })).toBe(true);
			expect(accepts('validate_coupon', {})).toBe(false);
			expect(accepts('validate_coupon', { code: '' })).toBe(false);
			expect(accepts('validate_coupon', { code: 'W'.repeat(65) })).toBe(false);
			expect(accepts('validate_coupon', { code: 'WINTER10', customerId: 'marie' })).toBe(false);
		});

		it('posts the code and the customer to the validation and answers its verdict', async () => {
			const verdict = { valid: false, coupon: { id: COUPON, code: 'WINTER10' }, reason: 'COUPON_EXPIRED' };
			const post = jest.spyOn(apiClient, 'post').mockResolvedValue(verdict as never);

			const answer = await call('validate_coupon', { code: 'WINTER10', customerId: CUSTOMER });

			expect(post).toHaveBeenCalledTimes(1);
			expect(post).toHaveBeenCalledWith('/api/coupons/validate', { code: 'WINTER10', customerId: CUSTOMER });
			expect(answer).toEqual(verdict);
		});
	});

	describe('get_gift_card_balance', () => {
		it('takes a code of 1 to 64 characters and an optional PIN', () => {
			expect(accepts('get_gift_card_balance', { code: 'ACME-GIFT-0042' })).toBe(true);
			expect(accepts('get_gift_card_balance', { code: 'ACME-GIFT-0042', pin: '4821' })).toBe(true);
			expect(accepts('get_gift_card_balance', {})).toBe(false);
			expect(accepts('get_gift_card_balance', { code: '' })).toBe(false);
			expect(accepts('get_gift_card_balance', { code: 'G'.repeat(65) })).toBe(false);
			expect(accepts('get_gift_card_balance', { code: 'ACME-GIFT-0042', pin: '' })).toBe(false);
		});

		it('reads the balance of the card by its code and PIN, both in the body and none in the URL', async () => {
			const balance = { balance: '25.000000', currency: 'EUR', status: 'ACTIVE' };
			const get = jest.spyOn(apiClient, 'get');
			const post = jest.spyOn(apiClient, 'post').mockResolvedValue(balance as never);

			const answer = await call('get_gift_card_balance', { code: 'ACME-GIFT-0042', pin: '4821' });

			expect(get).not.toHaveBeenCalled();
			expect(post).toHaveBeenCalledTimes(1);
			expect(post).toHaveBeenCalledWith('/api/gift-cards/balance', { code: 'ACME-GIFT-0042', pin: '4821' });
			expect(answer).toEqual(balance);
		});

		it("answers a card the organization does not hold with the API's reason", async () => {
			jest.spyOn(apiClient, 'post').mockRejectedValue(refused(404, 'GIFT_CARD_NOT_FOUND'));

			await expect(call('get_gift_card_balance', { code: 'ACME-GIFT-9999' })).rejects.toThrow(
				'Could not read the gift card balance: Request failed with status code 404: GIFT_CARD_NOT_FOUND'
			);
		});
	});

	it.each([
		['list_promotions', {}, 'get', 'Could not list the promotions'],
		['validate_coupon', { code: 'WINTER10' }, 'post', 'Could not validate the coupon'],
		[
			'get_gift_card_balance',
			{ code: 'ACME-GIFT-0042', pin: '4821' },
			'post',
			'Could not read the gift card balance'
		]
	] as const)(
		'%s keeps the HTTP error, its token and the arguments out of the error it throws',
		async (name, args, method, action) => {
			jest.spyOn(apiClient, method).mockRejectedValue(refused(403, 'Forbidden resource'));

			const thrown: unknown = await call(name, args).catch((error: unknown) => error);
			const everything = JSON.stringify(thrown, Object.getOwnPropertyNames(thrown));

			expect(thrown).toBeInstanceOf(Error);
			expect((thrown as Error).message).toBe(
				`${action}: Request failed with status code 403: Forbidden resource`
			);
			expect((thrown as { cause?: unknown }).cause).toBeUndefined();
			expect(everything).not.toContain('token-of-marie');
			expect(everything).not.toContain('4821');
		}
	);
});
