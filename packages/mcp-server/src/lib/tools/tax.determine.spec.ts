/**
 * `tax_determine` answers from the tax routes an installation serves today: the regime from `/tax-regimes/resolve`,
 * then, for an amount, the tax of one line and the rates applied under that regime from `/tax-rates/calculate`, and
 * without one the general rates from `/tax-rates/resolve`. It needs no route of the tax engine (no tax document,
 * trace or test bench), so it answers on an installation whose database holds none of their tables.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { registerTaxTools } from './tax';
import { TOOL_HINTS } from './tool-hints';
import { declaredToolMetadata } from './tool-metadata';

const CATEGORY = '00000000-0000-4000-8000-000000000301';
const REGIME = '00000000-0000-4000-8000-000000000311';
const EXPORT_REGIME_ID = '00000000-0000-4000-8000-000000000312';
const RATE = '00000000-0000-4000-8000-000000000321';
const EXPORT_RATE = '00000000-0000-4000-8000-000000000322';

type ToolCallback = (args: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }> }>;
type RegisteredTool = {
	inputSchema: z.ZodType<Record<string, unknown>>;
	annotations: unknown;
	callback: ToolCallback;
};
type RegisterConfig = { inputSchema: RegisteredTool['inputSchema']; annotations: unknown };

/** The tax tools as the server registers them. */
function registeredTaxTools(): Map<string, RegisteredTool> {
	const tools = new Map<string, RegisteredTool>();
	const server = {
		registerTool: (tool: string, config: RegisterConfig, callback: ToolCallback) =>
			tools.set(tool, { inputSchema: config.inputSchema, annotations: config.annotations, callback })
	};
	registerTaxTools(server as never);
	return tools;
}

/** Calls `tax_determine` with the arguments its schema parses them to, as the server does, and reads its answer. */
async function determine(args: Record<string, unknown>) {
	const tool = registeredTaxTools().get('tax_determine') as RegisteredTool;
	const result = await tool.callback(tool.inputSchema.parse(args));
	return JSON.parse(result.content[0].text);
}

const DOMESTIC_REGIME = { taxRegimeId: REGIME, code: 'DOMESTIC', name: 'Domestic', priority: 0, matchLevel: 'COUNTRY' };

const STANDARD_RATE = {
	taxRateId: RATE,
	taxCategoryId: CATEGORY,
	code: 'DE-VAT',
	name: 'VAT 19%',
	rate: '0.190000',
	isCompound: false,
	isInclusive: false,
	priority: 0,
	amountType: 'PERCENT',
	direction: 'SALE',
	parts: [],
	matchLevel: 'COUNTRY',
	isWinner: true
};

/** One tax line of a calculated line, as `/tax-rates/calculate` answers it. */
function taxLine(taxRateId: string, taxRegimeId: string, name: string, rate: string, amount: string) {
	return {
		taxRateId,
		taxRegimeId,
		code: 'DE-VAT',
		name,
		rate,
		isCompound: false,
		isInclusive: false,
		baseAmount: '100.000000',
		amount,
		quantity: '1.000000',
		currency: 'EUR',
		metadata: { rateChainIndex: 0, matchLevel: 'COUNTRY', partSequence: 0, baseFactor: '1.000000' }
	};
}

/** The calculation of one line of 100.00 with these tax lines. */
function calculationWith(taxRegimeId: string, taxLines: unknown[], taxTotal: string, grossTotal: string) {
	return {
		currency: 'EUR',
		netTotal: '100.000000',
		taxTotal,
		grossTotal,
		lines: [
			{
				taxCategoryId: CATEGORY,
				taxRegimeId,
				currency: 'EUR',
				netAmount: '100.000000',
				taxAmount: taxTotal,
				grossAmount: grossTotal,
				taxLines
			}
		]
	};
}

const CALCULATION = calculationWith(
	REGIME,
	[taxLine(RATE, REGIME, 'VAT 19%', '0.190000', '19.000000')],
	'19.000000',
	'119.000000'
);

/** The standard rate as the tool lists it from the calculation that applied it. */
const APPLIED_STANDARD_RATE = {
	taxRateId: RATE,
	code: 'DE-VAT',
	name: 'VAT 19%',
	rate: '0.190000',
	isCompound: false,
	isInclusive: false,
	matchLevel: 'COUNTRY'
};

/** The routes of an installation without the tax engine: the three tax routes answer, every other path is a 404. */
const ROUTES_OF_TODAY: Readonly<Record<string, unknown>> = {
	'/api/tax-regimes/resolve': DOMESTIC_REGIME,
	'/api/tax-rates/resolve': [STANDARD_RATE],
	'/api/tax-rates/calculate': CALCULATION
};

const notFound = (request: string) => Object.assign(new Error(`Cannot ${request}`), { response: { status: 404 } });

function answerAsToday(path: string): Promise<unknown> {
	const served = Object.prototype.hasOwnProperty.call(ROUTES_OF_TODAY, path);
	if (served) {
		return Promise.resolve(ROUTES_OF_TODAY[path]);
	}
	return Promise.reject(notFound(`POST ${path}`));
}

/** Answers the routes of today; any other request method answers 404. */
function serveRoutesOfToday() {
	const others = (['get', 'put', 'patch', 'delete'] as const).map((method) =>
		jest.spyOn(apiClient, method).mockRejectedValue(notFound(method.toUpperCase()))
	);
	const post = jest.spyOn(apiClient, 'post').mockImplementation((path: string) => answerAsToday(path) as never);
	return { post, others };
}

/** Answers the routes of today, these paths answering as given (a rejected promise for a refusal). */
function serveWith(answers: Record<string, () => Promise<unknown>>) {
	return jest.spyOn(apiClient, 'post').mockImplementation((path: string) => {
		const answer = answers[path];
		if (answer) {
			return answer() as never;
		}
		return answerAsToday(path) as never;
	});
}

const postedPaths = (post: jest.SpyInstance) => post.mock.calls.map(([path]) => path);

const MARIE_IN_BERLIN = {
	taxCategoryId: CATEGORY,
	partyTaxRegistrationPresent: true,
	documentDirection: 'SALE',
	countryCode: 'DE',
	postalCode: '10115',
	regionTaxInclusive: false
};

/** A regime assigned to the party whose one rate belongs to it alone, in two parts. */
const EXPORT_REGIME = {
	taxRegimeId: EXPORT_REGIME_ID,
	code: 'EXPORT',
	name: 'Export',
	priority: 10,
	matchLevel: 'PARTY_OVERRIDE'
};

const EXPORT_CALCULATION = calculationWith(
	EXPORT_REGIME_ID,
	[
		taxLine(EXPORT_RATE, EXPORT_REGIME_ID, 'Export levy', '0.050000', '3.000000'),
		taxLine(EXPORT_RATE, EXPORT_REGIME_ID, 'Export levy, state share', '0.050000', '2.000000')
	],
	'5.000000',
	'105.000000'
);

/** The route answers 400 when the general set holds no rate for the destination. */
const noGeneralRate = () => Promise.reject(new Error('No tax rate matches DE for the tax category "STANDARD".'));

const GENERAL_RATES_NOTE =
	'These are the general rates of the category: the rate route applies no regime. Give an amount and its ' +
	'currency for the rates applied under the selected regime.';

describe('tax_determine', () => {
	afterEach(() => jest.restoreAllMocks());

	it('answers from the routes of today only, with no tax engine route or table present', async () => {
		const { post, others } = serveRoutesOfToday();

		const withAmount = await determine({ ...MARIE_IN_BERLIN, amount: '100.00', currency: 'EUR' });
		const withoutAmount = await determine(MARIE_IN_BERLIN);

		expect(withAmount).toEqual({
			regime: DOMESTIC_REGIME,
			rates: [APPLIED_STANDARD_RATE],
			ratesAreGeneral: false,
			calculation: CALCULATION
		});
		expect(withoutAmount.rates).toEqual([STANDARD_RATE]);
		expect(postedPaths(post)).toEqual([
			'/api/tax-regimes/resolve',
			'/api/tax-rates/calculate',
			'/api/tax-regimes/resolve',
			'/api/tax-rates/resolve'
		]);
		expect(others.every((method) => method.mock.calls.length === 0)).toBe(true);
	});

	it('sends each route only the members its request reads, the amount as one line of the category', async () => {
		const { post } = serveRoutesOfToday();

		await determine({ ...MARIE_IN_BERLIN, amount: '100.00', quantity: '2', currency: 'EUR' });
		await determine(MARIE_IN_BERLIN);

		expect(post).toHaveBeenNthCalledWith(1, '/api/tax-regimes/resolve', {
			partyTaxRegistrationPresent: true,
			countryCode: 'DE',
			postalCode: '10115'
		});
		expect(post).toHaveBeenNthCalledWith(2, '/api/tax-rates/calculate', {
			partyTaxRegistrationPresent: true,
			documentDirection: 'SALE',
			countryCode: 'DE',
			postalCode: '10115',
			regionTaxInclusive: false,
			currency: 'EUR',
			lines: [{ taxCategoryId: CATEGORY, amount: '100.00', quantity: '2' }]
		});
		expect(post).toHaveBeenNthCalledWith(4, '/api/tax-rates/resolve', MARIE_IN_BERLIN);
	});

	it('lists the rates applied under a regime with its own rates, once each, from the calculation', async () => {
		const post = serveWith({
			'/api/tax-regimes/resolve': () => Promise.resolve(EXPORT_REGIME),
			'/api/tax-rates/calculate': () => Promise.resolve(EXPORT_CALCULATION),
			'/api/tax-rates/resolve': noGeneralRate
		});

		const answer = await determine({
			...MARIE_IN_BERLIN,
			taxRegimeId: EXPORT_REGIME_ID,
			amount: '100.00',
			currency: 'EUR'
		});

		expect(answer).toEqual({
			regime: EXPORT_REGIME,
			rates: [
				{
					taxRateId: EXPORT_RATE,
					code: 'DE-VAT',
					name: 'Export levy',
					rate: '0.050000',
					isCompound: false,
					isInclusive: false,
					matchLevel: 'COUNTRY'
				}
			],
			ratesAreGeneral: false,
			calculation: EXPORT_CALCULATION
		});
		expect(postedPaths(post)).toEqual(['/api/tax-regimes/resolve', '/api/tax-rates/calculate']);
	});

	it('says the rates listed without an amount are the general ones when a regime was selected', async () => {
		serveRoutesOfToday();

		const answer = await determine(MARIE_IN_BERLIN);

		expect(answer).toEqual({
			regime: DOMESTIC_REGIME,
			rates: [STANDARD_RATE],
			ratesAreGeneral: true,
			calculation: null,
			note: GENERAL_RATES_NOTE
		});
	});

	it('answers no regime when none matches, and the general rates without a note or a calculation', async () => {
		const post = serveWith({ '/api/tax-regimes/resolve': () => Promise.resolve('') });

		const answer = await determine({ countryCode: 'DE' });

		expect(answer).toEqual({ regime: null, rates: [STANDARD_RATE], ratesAreGeneral: true, calculation: null });
		expect(post).toHaveBeenCalledTimes(2);
	});

	it('adds to a refusal of the general rates under a selected regime that an amount gives its own', async () => {
		serveWith({
			'/api/tax-regimes/resolve': () => Promise.resolve(EXPORT_REGIME),
			'/api/tax-rates/resolve': noGeneralRate
		});

		await expect(determine({ ...MARIE_IN_BERLIN, taxRegimeId: EXPORT_REGIME_ID })).rejects.toThrow(
			'Could not determine the tax at POST /api/tax-rates/resolve: No tax rate matches DE for the tax category ' +
				`"STANDARD". ${GENERAL_RATES_NOTE}`
		);
	});

	it('refuses an amount without its currency before calling any route', async () => {
		const { post } = serveRoutesOfToday();

		await expect(determine({ ...MARIE_IN_BERLIN, amount: '100.00' })).rejects.toThrow(
			'Give the currency of the amount, for example EUR. Nothing was determined.'
		);
		expect(post).not.toHaveBeenCalled();
	});

	it('names the route that refused and its reason, and calls no route after it', async () => {
		const post = serveWith({
			'/api/tax-regimes/resolve': () => Promise.reject(new Error('Forbidden resource'))
		});

		await expect(determine({ ...MARIE_IN_BERLIN, amount: '100.00', currency: 'EUR' })).rejects.toThrow(
			'Could not determine the tax at POST /api/tax-regimes/resolve: Forbidden resource'
		);
		expect(post).toHaveBeenCalledTimes(1);
	});

	it('keeps the HTTP error, and the token in its request headers, out of the error it throws', async () => {
		const refusal = Object.assign(new Error('Forbidden resource'), {
			config: { headers: { Authorization: 'Bearer token-of-marie' } }
		});
		serveWith({ '/api/tax-regimes/resolve': () => Promise.reject(refusal) });

		const thrown: unknown = await determine({ ...MARIE_IN_BERLIN, amount: '100.00', currency: 'EUR' }).catch(
			(error: unknown) => error
		);

		expect(thrown).toBeInstanceOf(Error);
		expect((thrown as { cause?: unknown }).cause).toBeUndefined();
		expect(JSON.stringify(thrown, Object.getOwnPropertyNames(thrown))).not.toContain('token-of-marie');
	});

	it('declares its group, routes, permissions and feature code, and reads only', () => {
		const tool = registeredTaxTools().get('tax_determine');

		expect(tool?.annotations).toEqual(TOOL_HINTS.readOnly);
		expect(declaredToolMetadata('tax_determine')).toEqual({
			group: 'tax',
			feature: 'FEATURE_TAX',
			permissions: ['TAX_RATES_VIEW', 'TAX_REGIMES_VIEW'],
			route: { method: 'POST', path: '/api/tax-rates/resolve' },
			reads: [
				{ method: 'POST', path: '/api/tax-regimes/resolve' },
				{ method: 'POST', path: '/api/tax-rates/calculate' }
			],
			writes: false,
			preview: 'none',
			derivedEffects: false,
			legacy: false
		});
	});
});
