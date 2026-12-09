import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { explained } from '../common/error-utils';
import { registerReadTool } from './tool-conventions';
import { ToolArgs } from './tool-helper';
import { McpToolRoute } from './tool-metadata';
import { buildListQuery, pageAnswerOf, validateOrganizationContext } from './utils';

const PROMOTION_PAGE_PATH = '/api/promotions/pagination';
const COUPON_VALIDATION_PATH = '/api/coupons/validate';
const GIFT_CARD_BALANCE_PATH = '/api/gift-cards/balance';

const PROMOTIONS_GROUP = 'promotions';

/** The promotion and coupon routes are gated by `FEATURE_PROMOTION`, the gift card routes by `FEATURE_GIFT_CARDS`. */
const PROMOTIONS = { group: PROMOTIONS_GROUP, feature: 'FEATURE_PROMOTION' };
const GIFT_CARDS = { group: PROMOTIONS_GROUP, feature: 'FEATURE_GIFT_CARDS' };

const PROMOTION_PAGE: McpToolRoute = { method: 'GET', path: PROMOTION_PAGE_PATH };
const COUPON_VALIDATION: McpToolRoute = { method: 'POST', path: COUPON_VALIDATION_PATH };
const GIFT_CARD_BALANCE: McpToolRoute = { method: 'POST', path: GIFT_CARD_BALANCE_PATH };

const DEFAULT_PAGE_SIZE = 20;

const PROMOTION_STATUSES = ['DRAFT', 'ACTIVE', 'INACTIVE', 'EXPIRED'] as const;
const PROMOTION_TYPES = ['STANDARD', 'BUY_GET', 'FREE_SHIPPING', 'BUNDLE', 'FREE_ITEM'] as const;

/** The longest coupon or gift card code the routes store. */
const LONGEST_CODE = 64;

interface PromotionListArgs extends ToolArgs {
	status?: string;
	type?: string;
	campaignId?: string;
	page?: number;
	limit?: number;
}

interface CouponValidationArgs extends ToolArgs {
	code: string;
	customerId?: string;
}

interface GiftCardBalanceArgs extends ToolArgs {
	code: string;
	pin?: string;
}

/** A page of the promotions of the caller's organization: the pagination route reads `skip` as the page number. */
async function listPromotions(args: PromotionListArgs) {
	const { page = 1, limit = DEFAULT_PAGE_SIZE, status, type, campaignId } = args;
	const scope = validateOrganizationContext();
	const params = buildListQuery(scope, { status, type, campaignId }, { page, limit, skipIsPage: true });
	const answer = await apiClient.get<{ items?: unknown[]; total?: number }>(PROMOTION_PAGE_PATH, { params });
	return pageAnswerOf(answer, page, limit);
}

/** The body of `POST /coupons/validate`: the code, and the customer whose own limit is checked. */
function validateCoupon({ code, customerId }: CouponValidationArgs) {
	return apiClient.post(COUPON_VALIDATION_PATH, { code, customerId });
}

/** The body of `POST /gift-cards/balance`: the code and the PIN travel in the body, never in the URL. */
function readGiftCardBalance({ code, pin }: GiftCardBalanceArgs) {
	return apiClient.post(GIFT_CARD_BALANCE_PATH, { code, pin });
}

function registerPromotionListTool(server: McpServer): void {
	registerReadTool<PromotionListArgs>(server, {
		name: 'list_promotions',
		description:
			"The organization's promotions (title, code, type, status, window, priority, stacking, usage and budget), " +
			'filtered by status, type or campaign, a page at a time. Reads GET /promotions/pagination under ' +
			'PROMOTIONS_VIEW, where FEATURE_PROMOTION is on.',
		schema: {
			status: z.enum(PROMOTION_STATUSES).optional().describe('One status, for example ACTIVE'),
			type: z.enum(PROMOTION_TYPES).optional().describe('One type, for example BUY_GET'),
			campaignId: z.string().uuid().optional().describe('The campaign the promotions belong to'),
			page: z.number().int().min(1).optional().describe('The page, from 1 (default 1)'),
			limit: z.number().int().min(1).max(100).optional().describe('Promotions per page (default 20, at most 100)')
		},
		metadata: { ...PROMOTIONS, permissions: ['PROMOTIONS_VIEW'], route: PROMOTION_PAGE },
		read: (args) => explained('Could not list the promotions', () => listPromotions(args))
	});
}

function registerCouponValidationTool(server: McpServer): void {
	registerReadTool<CouponValidationArgs>(server, {
		name: 'validate_coupon',
		description:
			'Whether a coupon code may be used now and, when it may not, why: COUPON_INVALID (no such code in the ' +
			'organization), COUPON_NOT_LINKED, COUPON_INACTIVE, COUPON_EXPIRED (outside its window), ' +
			'COUPON_LIMIT_EXCEEDED, or COUPON_CUSTOMER_LIMIT_EXCEEDED for the customer given. Uses nothing up: a use is ' +
			'taken only at checkout. Reads POST /coupons/validate under COUPONS_VIEW, where FEATURE_PROMOTION is on, in ' +
			'the organization of the signed-in user. The code is never logged.',
		schema: {
			code: z.string().min(1).max(LONGEST_CODE).describe('The code as typed, for example WINTER10'),
			customerId: z
				.string()
				.uuid()
				.optional()
				.describe("The customer who presents it, to check the code's limit per customer")
		},
		metadata: { ...PROMOTIONS, permissions: ['COUPONS_VIEW'], route: COUPON_VALIDATION, privateArguments: true },
		read: (args) => explained('Could not validate the coupon', () => validateCoupon(args))
	});
}

function registerGiftCardBalanceTool(server: McpServer): void {
	registerReadTool<GiftCardBalanceArgs>(server, {
		name: 'get_gift_card_balance',
		description:
			'The balance, currency and status of a gift card, from its code and, for a card that carries one, its PIN ' +
			'(a card with a PIN is refused without the right one). The balance is read from the card ledger, as the ' +
			'card would spend it. Reads POST /gift-cards/balance under GIFT_CARDS_VIEW, where FEATURE_GIFT_CARDS is on: ' +
			'only a card of the organization of the signed-in user is found. The code and the PIN are sent in the ' +
			'request body, never in the URL, and are never logged.',
		schema: {
			code: z.string().min(1).max(LONGEST_CODE).describe('The code printed on the card'),
			pin: z.string().min(1).max(255).optional().describe('The PIN of the card, when it carries one')
		},
		metadata: {
			...GIFT_CARDS,
			permissions: ['GIFT_CARDS_VIEW'],
			route: GIFT_CARD_BALANCE,
			privateArguments: true
		},
		read: (args) => explained('Could not read the gift card balance', () => readGiftCardBalance(args))
	});
}

/**
 * The promotion tools, over the promotion, coupon and gift card routes: each call runs as the signed-in user, under
 * the route's own permission and feature code, and writes nothing.
 */
export function registerPromotionTools(server: McpServer): void {
	registerPromotionListTool(server);
	registerCouponValidationTool(server);
	registerGiftCardBalanceTool(server);
}
