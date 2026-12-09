import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { explained } from '../common/error-utils';
import { registerReadTool } from './tool-conventions';
import { ToolArgs } from './tool-helper';
import { McpToolRoute } from './tool-metadata';

const PRICE_LISTS_PATH = '/api/price-lists';

/** What every pricing tool declares: its group and the feature code its routes are gated by. */
const PRICING = { group: 'pricing', feature: 'FEATURE_PRICING' };

const SIMULATE_PRICE_LIST: McpToolRoute = { method: 'POST', path: '/api/price-lists/:id/simulate' };

/** A quantity the resolution reads exactly: up to 14 whole digits and 6 decimals, without a sign or an exponent. */
const EXACT_QUANTITY = /^\d{1,14}(?:\.\d{1,6})?$/;

interface SimulatePriceListArgs extends ToolArgs {
	priceListId: string;
	variantIds: string[];
	currency: string;
	quantity?: string;
	date?: string;
	channelId?: string;
	regionId?: string;
	customerId?: string;
	customerGroupIds?: string[];
}

/** The body of `POST /price-lists/:id/simulate`: the fields of its DTO the call states. */
function simulationContextOf(args: SimulatePriceListArgs) {
	const { variantIds, currency, quantity, date, channelId, regionId, customerId, customerGroupIds } = args;
	return { variantIds, currency, quantity, date, channelId, regionId, customerId, customerGroupIds };
}

function simulatePriceList(args: SimulatePriceListArgs) {
	const context = simulationContextOf(args);
	return apiClient.post(`${PRICE_LISTS_PATH}/${args.priceListId}/simulate`, context);
}

function registerSimulatePriceListTool(server: McpServer): void {
	registerReadTool<SimulatePriceListArgs>(server, {
		name: 'simulate_price_list',
		description:
			'What a price list would charge, without activating it or writing anything: for each variant, the price ' +
			'the list resolves for the currency, quantity, date, channel, region and customer given, as if the list ' +
			'were active, so a draft list can be checked before it goes live. A variant the list holds no price for ' +
			'answers its catalogue retail price (source VARIANT_RETAIL_PRICE). Reads POST /price-lists/:id/simulate ' +
			'under PRICE_LISTS_SIMULATE, where FEATURE_PRICING is on, in the organization of the signed-in user.',
		schema: {
			priceListId: z.string().uuid().describe('The price list, for example 6f1c2a4e-8b3d-4c5e-9f60-1a2b3c4d5e6f'),
			variantIds: z
				.array(z.string().uuid())
				.min(1)
				.max(100)
				.describe('The product variants to price, at most 100'),
			currency: z.string().length(3).describe('The currency to price in, ISO 4217, for example EUR'),
			quantity: z
				.string()
				.regex(EXACT_QUANTITY, 'An exact decimal, for example "12" or "2.5"')
				.optional()
				.describe('The quantity of each variant, for a price with quantity breaks (default 1)'),
			date: z
				.string()
				.datetime({ offset: true })
				.optional()
				.describe('When the price applies, for example 2026-12-24T09:00:00Z; now when omitted'),
			channelId: z.string().uuid().optional().describe('The sales channel the price is asked for'),
			regionId: z.string().uuid().optional().describe('The region the price is asked for'),
			customerId: z.string().uuid().optional().describe('The customer the price is asked for'),
			customerGroupIds: z
				.array(z.string().uuid())
				.max(100)
				.optional()
				.describe('The customer groups the customer belongs to, at most 100')
		},
		metadata: { ...PRICING, permissions: ['PRICE_LISTS_SIMULATE'], route: SIMULATE_PRICE_LIST },
		read: (args) => explained('Could not simulate the price list', () => simulatePriceList(args))
	});
}

/** The pricing tools, over the pricing routes: each call runs as the signed-in user, under the route's permission. */
export function registerPricingTools(server: McpServer): void {
	registerSimulatePriceListTool(server);
}
