import { BadRequestException, Type, ValidationPipe } from '@nestjs/common';
import { PIPES_METADATA } from '@nestjs/common/constants';
import { getMetadataStorage } from 'class-validator';
import { CreateTaxRateDTO, ResolveTaxRateDTO, TaxCalculationDTO, UpdateTaxRateDTO } from './tax-rate/dto';
import { TaxRateController } from './tax-rate/tax-rate.controller';
import { TaxRateService } from './tax-rate/tax-rate.service';
import { CreateTaxRegimeDTO, ResolveTaxRegimeDTO, UpdateTaxRegimeDTO } from './tax-regime/dto';
import { TaxRegimeController } from './tax-regime/tax-regime.controller';
import { TaxRegimeService } from './tax-regime/tax-regime.service';

/**
 * A JSON body carries a date as a string. Every dated member of a tax request has to turn that string into
 * the instant it names under the pipe its own route runs, and still refuse a string that names no instant,
 * a day the calendar does not have included: the engine's parser would roll it over to a later day.
 */

const ORGANIZATION_ID = '00000000-0000-4000-8000-000000000002';
const TAX_CATEGORY_ID = '00000000-0000-4000-8000-000000000010';
const INSTANT = '2026-03-01T09:30:00.250Z';
const MEMBERSHIP_CONSTRAINT = 'OrganizationBelongsToUserConstraint';

type Body = Record<string, unknown>;

interface DatedRoute {
	route: string;
	controller: Type<unknown>;
	handler: string;
	bodyIndex: number;
	dto: Type<object>;
	required: Body;
	dates: string[];
}

const DATED_ROUTES: DatedRoute[] = [
	{
		route: 'POST /tax-rates/resolve',
		controller: TaxRateController,
		handler: 'resolve',
		bodyIndex: 0,
		dto: ResolveTaxRateDTO,
		required: {},
		dates: ['at']
	},
	{
		route: 'POST /tax-rates/calculate',
		controller: TaxRateController,
		handler: 'calculate',
		bodyIndex: 0,
		dto: TaxCalculationDTO,
		required: { currency: 'USD', lines: [] },
		dates: ['at']
	},
	{
		route: 'POST /tax-regimes/resolve',
		controller: TaxRegimeController,
		handler: 'resolve',
		bodyIndex: 0,
		dto: ResolveTaxRegimeDTO,
		required: {},
		dates: ['at']
	},
	{
		route: 'POST /tax-rates',
		controller: TaxRateController,
		handler: 'create',
		bodyIndex: 0,
		dto: CreateTaxRateDTO,
		required: { organizationId: ORGANIZATION_ID, taxCategoryId: TAX_CATEGORY_ID, rate: 0.2, name: 'Acme VAT' },
		dates: ['startsAt', 'endsAt']
	},
	{
		route: 'PUT /tax-rates/:id',
		controller: TaxRateController,
		handler: 'update',
		bodyIndex: 1,
		dto: UpdateTaxRateDTO,
		required: {},
		dates: ['startsAt', 'endsAt']
	},
	{
		route: 'POST /tax-regimes',
		controller: TaxRegimeController,
		handler: 'create',
		bodyIndex: 0,
		dto: CreateTaxRegimeDTO,
		required: { organizationId: ORGANIZATION_ID, name: 'Acme domestic', code: 'DOMESTIC' },
		dates: ['startsAt', 'endsAt']
	},
	{
		route: 'PUT /tax-regimes/:id',
		controller: TaxRegimeController,
		handler: 'update',
		bodyIndex: 1,
		dto: UpdateTaxRegimeDTO,
		required: {},
		dates: ['startsAt', 'endsAt']
	}
];

const DATED_MEMBERS = DATED_ROUTES.flatMap((route) =>
	route.dates.map((member): [string, string, DatedRoute] => [route.route, member, route])
);

/** Strings a dated member accepts, with the instant each one names. */
const READABLE_DATES: [string, string][] = [
	[INSTANT, INSTANT],
	['2024-02-29', '2024-02-29T00:00:00.000Z']
];

/** Strings a dated member refuses: no date at all, days the calendar does not have, and an hour past 23. */
const UNREADABLE_DATES = [
	'next tuesday',
	'2026-02-30T00:00:00.000Z',
	'2025-02-29',
	'2026-04-31T10:00:00Z',
	'2026-02-28T24:00:00Z'
];

const READABLE_CASES = DATED_MEMBERS.flatMap(([name, member, route]) =>
	READABLE_DATES.map(([text, instant]): [string, string, string, string, DatedRoute] => [
		name,
		member,
		text,
		instant,
		route
	])
);

const UNREADABLE_CASES = DATED_MEMBERS.flatMap(([name, member, route]) =>
	UNREADABLE_DATES.map((text): [string, string, string, DatedRoute] => [name, member, text, route])
);

/** The pipe the route runs, as its decorator attached it to the handler. */
function routePipe(route: DatedRoute): ValidationPipe {
	const handler = Reflect.getOwnPropertyDescriptor(route.controller.prototype, route.handler)?.value;
	const pipes = Reflect.getMetadata(PIPES_METADATA, handler) as unknown[];

	expect(pipes).toHaveLength(1);
	expect(pipes[0]).toBeInstanceOf(ValidationPipe);

	return pipes[0] as ValidationPipe;
}

/** Runs a JSON body through the route's pipe the way the framework does for its `@Body()` argument. */
async function validateBody(route: DatedRoute, body: Body): Promise<Body> {
	const pipe = routePipe(route);
	const validated = await pipe.transform(body, { type: 'body', metatype: route.dto });

	return validated as Body;
}

/** The body a route takes with one dated member set to the value given. */
function bodyWith(route: DatedRoute, member: string, value: unknown): Body {
	return { ...route.required, [member]: value };
}

function routeOf(path: string): DatedRoute {
	const found = DATED_ROUTES.find((route) => route.route === path);
	if (!found) {
		throw new Error(`No dated route ${path}`);
	}
	return found;
}

/**
 * The organization membership check of a create body reads the signed-in user and the database, so it is
 * answered yes. The spy goes on the constraint class the DTO registered: a deep import of that class loads a
 * second copy of its module under this package's test runner, and a spy on that copy never runs.
 */
function allowOrganizationMembership(dto: Type<object>): void {
	const metadatas = getMetadataStorage().getTargetValidationMetadatas(dto, '', true, false);
	const membership = metadatas.find((metadata) => metadata.constraintCls?.name === MEMBERSHIP_CONSTRAINT);
	if (!membership) {
		throw new Error(`${dto.name} registers no ${MEMBERSHIP_CONSTRAINT}`);
	}
	const prototype = membership.constraintCls.prototype as { validate: () => Promise<boolean> };

	jest.spyOn(prototype, 'validate').mockResolvedValue(true);
}

beforeEach(() => {
	allowOrganizationMembership(CreateTaxRateDTO);
	allowOrganizationMembership(CreateTaxRegimeDTO);
});

afterEach(() => {
	jest.restoreAllMocks();
});

describe('dated members of the tax request bodies', () => {
	it.each(DATED_ROUTES.map((route): [string, DatedRoute] => [route.route, route]))(
		'%s types its body with the DTO the pipe validates',
		(_name, route) => {
			const types = Reflect.getMetadata(
				'design:paramtypes',
				route.controller.prototype,
				route.handler
			) as unknown[];

			expect(types[route.bodyIndex]).toBe(route.dto);
		}
	);

	it.each(READABLE_CASES)(
		'%s accepts `%s` sent as "%s", as the instant it names',
		async (_name, member, text, instant, route) => {
			const validated = await validateBody(route, bodyWith(route, member, text));

			expect(validated[member]).toBeInstanceOf(Date);
			expect((validated[member] as Date).toISOString()).toBe(instant);
		}
	);

	it.each(UNREADABLE_CASES)('%s refuses `%s` sent as "%s" with a 400', async (_name, member, text, route) => {
		const refusal = validateBody(route, bodyWith(route, member, text));

		await expect(refusal).rejects.toBeInstanceOf(BadRequestException);
		await expect(refusal).rejects.toMatchObject({
			response: { message: [`${member} must be a Date instance`] }
		});
	});

	it.each(DATED_MEMBERS)('%s keeps `%s` sent as a Date', async (_name, member, route) => {
		const validated = await validateBody(route, bodyWith(route, member, new Date(INSTANT)));

		expect(validated[member]).toEqual(new Date(INSTANT));
	});

	it.each(DATED_MEMBERS)('%s leaves `%s` absent when the body omits it', async (_name, member, route) => {
		const validated = await validateBody(route, { ...route.required });

		expect(validated[member]).toBeUndefined();
	});
});

describe('the instant a resolution is evaluated at', () => {
	it('POST /tax-rates/resolve evaluates at the instant sent, and at the current time when none is', async () => {
		const route = routeOf('POST /tax-rates/resolve');
		const resolve = jest.fn().mockResolvedValue([]);
		const controller = new TaxRateController({ resolve } as unknown as TaxRateService);
		const dated = await validateBody(route, bodyWith(route, 'at', INSTANT));
		const undated = await validateBody(route, { ...route.required });

		await controller.resolve(dated as unknown as ResolveTaxRateDTO);
		await controller.resolve(undated as unknown as ResolveTaxRateDTO);

		expect(resolve.mock.calls[0][0].now).toEqual(new Date(INSTANT));
		expect(resolve.mock.calls[1][0].now).toBeUndefined();
	});

	it('POST /tax-rates/calculate evaluates at the instant sent, and at the current time when none is', async () => {
		const route = routeOf('POST /tax-rates/calculate');
		const calculate = jest.fn().mockResolvedValue({ lines: [] });
		const controller = new TaxRateController({ calculate } as unknown as TaxRateService);
		const dated = await validateBody(route, bodyWith(route, 'at', INSTANT));
		const undated = await validateBody(route, { ...route.required });

		await controller.calculate(dated as unknown as TaxCalculationDTO);
		await controller.calculate(undated as unknown as TaxCalculationDTO);

		expect(calculate.mock.calls[0][0].now).toEqual(new Date(INSTANT));
		expect(calculate.mock.calls[1][0].now).toBeUndefined();
	});

	it('POST /tax-regimes/resolve evaluates at the instant sent, and at the current time when none is', async () => {
		const route = routeOf('POST /tax-regimes/resolve');
		const resolveRegime = jest.fn().mockResolvedValue(undefined);
		const controller = new TaxRegimeController({ resolveRegime } as unknown as TaxRegimeService);
		const dated = await validateBody(route, bodyWith(route, 'at', INSTANT));
		const undated = await validateBody(route, { ...route.required });

		await controller.resolve(dated as unknown as ResolveTaxRegimeDTO);
		await controller.resolve(undated as unknown as ResolveTaxRegimeDTO);

		expect(resolveRegime.mock.calls[0][0].now).toEqual(new Date(INSTANT));
		expect(resolveRegime.mock.calls[1][0].now).toBeUndefined();
	});
});
