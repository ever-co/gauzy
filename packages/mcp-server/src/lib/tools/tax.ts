import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { sanitizeErrorMessage } from '../common/error-utils';
import { registerReadTool } from './tool-conventions';
import { McpToolGroup } from './tool-groups';
import { ToolArgs } from './tool-helper';
import { McpToolRoute } from './tool-metadata';

const TAX_GROUP = 'tax';

/** The tax tools: registered only where `GAUZY_MCP_TOOLS_TAX` is exactly `true`, granted by `tax:read`. */
export const TAX_TOOL_GROUP: Readonly<McpToolGroup> = Object.freeze({ key: TAX_GROUP, enabledByDefault: false });

/** What every tax tool declares: its group and the feature code its routes are gated by. */
const TAX = { group: TAX_GROUP, feature: 'FEATURE_TAX' };

const RESOLVE_REGIME_PATH = '/api/tax-regimes/resolve';
const RESOLVE_RATES_PATH = '/api/tax-rates/resolve';
const CALCULATE_PATH = '/api/tax-rates/calculate';

const RESOLVE_REGIME: McpToolRoute = { method: 'POST', path: RESOLVE_REGIME_PATH };
const RESOLVE_RATES: McpToolRoute = { method: 'POST', path: RESOLVE_RATES_PATH };
const CALCULATE: McpToolRoute = { method: 'POST', path: CALCULATE_PATH };

/** The exact decimal the calculation route takes for an amount or a quantity; a JSON number is refused there. */
const EXACT_DECIMAL = /^-?\d{1,14}(\.\d{1,12})?$/;

const DOCUMENT_DIRECTIONS = ['SALE', 'PURCHASE'] as const;

type DocumentDirection = (typeof DOCUMENT_DIRECTIONS)[number];

/** The party and the destination, as the regime route reads them. */
interface RegimeRequest {
	taxRegimeId?: string;
	partyTaxRegistrationPresent?: boolean;
	regionId?: string;
	countryCode?: string;
	provinceCode?: string;
	postalCode?: string;
}

/** What the rate routes read of the document besides: its side, and whether prices at the destination include tax. */
interface DocumentTerms {
	documentDirection?: DocumentDirection;
	regionTaxInclusive?: boolean;
}

interface RatesRequest extends RegimeRequest, DocumentTerms {
	taxCategoryId?: string;
}

/** The amount asked as one line of the category, taxed at the request's destination. */
interface CalculationRequest extends RegimeRequest, DocumentTerms {
	currency: string;
	lines: Array<{ taxCategoryId?: string; amount: string; quantity?: string }>;
}

interface TaxDetermineArgs extends ToolArgs, RatesRequest {
	amount?: string;
	quantity?: string;
	currency?: string;
}

function regimeRequestOf(args: TaxDetermineArgs): RegimeRequest {
	return {
		taxRegimeId: args.taxRegimeId,
		partyTaxRegistrationPresent: args.partyTaxRegistrationPresent,
		regionId: args.regionId,
		countryCode: args.countryCode,
		provinceCode: args.provinceCode,
		postalCode: args.postalCode
	};
}

function documentTermsOf(args: TaxDetermineArgs): DocumentTerms {
	return { documentDirection: args.documentDirection, regionTaxInclusive: args.regionTaxInclusive };
}

function ratesRequestOf(args: TaxDetermineArgs): RatesRequest {
	return { ...regimeRequestOf(args), ...documentTermsOf(args), taxCategoryId: args.taxCategoryId };
}

function calculationRequestOf(args: TaxDetermineArgs, amount: string, currency: string): CalculationRequest {
	const line = { taxCategoryId: args.taxCategoryId, amount, quantity: args.quantity };
	return { ...regimeRequestOf(args), ...documentTermsOf(args), currency, lines: [line] };
}

/** One tax line of a calculated line: one per part of each rate applied, in the order the rates were applied. */
interface CalculatedTaxLine {
	taxRateId?: string;
	code?: string;
	name?: string;
	rate?: string;
	isCompound?: boolean;
	isInclusive?: boolean;
	metadata?: { matchLevel?: string };
}

/** What the tool reads of a calculation: the tax lines of its one line. */
interface CalculationAnswer {
	lines?: Array<{ taxLines?: CalculatedTaxLine[] }>;
}

/**
 * `/tax-rates/resolve` resolves the category's general rates only: it selects no regime, so a rate that belongs to a
 * regime is never among them. The calculation applies the selected regime's rates.
 */
const GENERAL_RATES_NOTE =
	'These are the general rates of the category: the rate route applies no regime. Give an amount and its ' +
	'currency for the rates applied under the selected regime.';

/** Posts to a tax route; a failure names the route, the reason the API gave and, when one is given, a hint. */
async function postToTaxRoute<T>(path: string, body: object, hint?: string): Promise<T> {
	try {
		return await apiClient.post<T>(path, body);
	} catch (error) {
		const reason = `Could not determine the tax at POST ${path}: ${sanitizeErrorMessage(error)}`;
		const message = [reason, hint].filter(Boolean).join(' ');
		// No cause: the HTTP error holds the request headers (the token), which the transports log in full
		throw new Error(message);
	}
}

/** The regime route answers an empty body when no regime matches and none is assigned. */
function regimeOf(answer: unknown): unknown {
	const selected = typeof answer === 'object' && answer !== null;
	if (selected) {
		return answer;
	}
	return null;
}

/** The identity of the rate a tax line came from: the parts of one rate share it. */
function rateKeyOf(line: CalculatedTaxLine, index: number): string {
	return line.taxRateId ?? `line-${index}`;
}

/** A rate the calculation applied, read off its first tax line (whose name is the rate's, or its first part's label). */
function appliedRateOf(line: CalculatedTaxLine) {
	return {
		taxRateId: line.taxRateId ?? null,
		code: line.code ?? null,
		name: line.name ?? null,
		rate: line.rate ?? null,
		isCompound: line.isCompound ?? false,
		isInclusive: line.isInclusive ?? false,
		matchLevel: line.metadata?.matchLevel ?? null
	};
}

/** The rates the calculation applied under the selected regime, once each, in the order they were applied. */
function appliedRatesOf(calculation: CalculationAnswer) {
	const taxLines = calculation.lines?.[0]?.taxLines ?? [];
	const firstLines = new Map<string, CalculatedTaxLine>();
	taxLines.forEach((line, index) => {
		const key = rateKeyOf(line, index);
		if (!firstLines.has(key)) {
			firstLines.set(key, line);
		}
	});
	return [...firstLines.values()].map(appliedRateOf);
}

/**
 * The calculation a call asks for: none without an amount. The route keeps no default currency, so an amount without
 * its currency is refused before any call.
 */
function calculationAskedBy(args: TaxDetermineArgs): CalculationRequest | null {
	if (args.amount === undefined) {
		return null;
	}
	if (!args.currency) {
		throw new Error('Give the currency of the amount, for example EUR. Nothing was determined.');
	}
	return calculationRequestOf(args, args.amount, args.currency);
}

/** For an amount: the tax of one line, and the rates that calculation applied under the selected regime. */
async function determineWithAmount(regime: unknown, request: CalculationRequest) {
	const calculation = await postToTaxRoute<CalculationAnswer>(CALCULATE_PATH, request);
	return { regime, rates: appliedRatesOf(calculation), ratesAreGeneral: false, calculation };
}

/** Without an amount: the general rates of the category, said so when a regime was selected. */
async function determineWithoutAmount(regime: unknown, args: TaxDetermineArgs) {
	const regimeSelected = regime !== null;
	let hint: string | undefined;
	if (regimeSelected) {
		hint = GENERAL_RATES_NOTE;
	}
	const rates = await postToTaxRoute(RESOLVE_RATES_PATH, ratesRequestOf(args), hint);
	const answer = { regime, rates, ratesAreGeneral: true, calculation: null };
	if (!regimeSelected) {
		return answer;
	}
	return { ...answer, note: GENERAL_RATES_NOTE };
}

/** The regime and the rates and, for an amount, the tax of one line, each read from a tax route. */
async function determineTax(args: TaxDetermineArgs) {
	const calculationRequest = calculationAskedBy(args);
	const regimeAnswer = await postToTaxRoute(RESOLVE_REGIME_PATH, regimeRequestOf(args));
	const regime = regimeOf(regimeAnswer);
	if (calculationRequest) {
		return determineWithAmount(regime, calculationRequest);
	}
	return determineWithoutAmount(regime, args);
}

function optionalExactDecimal(description: string) {
	const decimal = z.string().regex(EXACT_DECIMAL, 'An exact decimal string, for example "49.98"');
	return decimal.optional().describe(description);
}

function registerTaxDetermineTool(server: McpServer): void {
	registerReadTool<TaxDetermineArgs>(server, {
		name: 'tax_determine',
		description:
			'Determines the tax of a sale or a purchase from the configured categories, rates and regimes: the regime ' +
			'selected for the party and the destination, and the rates in the order they are applied. With an amount, ' +
			'the net, tax and gross of one line with one tax line per rate part, and the rates applied under the ' +
			'selected regime; without one, the general rates of the category (ratesAreGeneral, with a note when a ' +
			'regime was selected, whose own rates they do not include). Stores nothing. Reads POST ' +
			'/tax-regimes/resolve under TAX_REGIMES_VIEW, then POST /tax-rates/calculate with an amount or POST ' +
			'/tax-rates/resolve without one, under TAX_RATES_VIEW, where FEATURE_TAX is on. Determination happens at ' +
			'the current time, in the organization of the signed-in user.',
		schema: {
			taxCategoryId: z
				.string()
				.uuid()
				.optional()
				.describe("The item's tax category; the organization's default category when omitted"),
			taxRegimeId: z
				.string()
				.uuid()
				.optional()
				.describe("The regime assigned to the party; it wins over the destination's regime"),
			partyTaxRegistrationPresent: z
				.boolean()
				.optional()
				.describe('Whether the party states a usable tax registration number, which a regime may require'),
			documentDirection: z
				.enum(DOCUMENT_DIRECTIONS)
				.optional()
				.describe('The side of the document: SALE (the default) or PURCHASE'),
			regionId: z.string().uuid().optional().describe('The destination region'),
			countryCode: z
				.string()
				.length(2)
				.optional()
				.describe('The destination country, ISO 3166-1 alpha-2, for example DE'),
			provinceCode: z.string().max(16).optional().describe('The destination province or state, for example CA'),
			postalCode: z.string().max(32).optional().describe('The destination postal code, for example 90210'),
			regionTaxInclusive: z
				.boolean()
				.optional()
				.describe('Whether prices at the destination include tax, so the amount is a gross'),
			amount: optionalExactDecimal(
				'The amount to calculate the tax of: a net, or a gross where the rates include tax, for example "100.00"'
			),
			quantity: optionalExactDecimal(
				'The quantity of the line, for a rate with a fixed amount per unit (default 1); read with an amount'
			),
			currency: z
				.string()
				.length(3)
				.optional()
				.describe('The currency of the amount, ISO 4217, for example EUR; required with an amount')
		},
		metadata: {
			...TAX,
			permissions: ['TAX_RATES_VIEW', 'TAX_REGIMES_VIEW'],
			route: RESOLVE_RATES,
			reads: [RESOLVE_REGIME, CALCULATE]
		},
		read: (args) => determineTax(args)
	});
}

/** Registers the tax tools: each reads an existing tax route as the signed-in user. */
export function registerTaxTools(server: McpServer): void {
	registerTaxDetermineTool(server);
}
