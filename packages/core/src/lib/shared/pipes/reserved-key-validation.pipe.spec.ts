import { ArgumentMetadata, BadRequestException, PipeTransform, Type, ValidationPipe } from '@nestjs/common';
import type { ValidationPipeOptions } from '@nestjs/common';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { PipesConsumer } from '@nestjs/core/pipes/pipes-consumer';
import { GqlParamtype } from '@nestjs/graphql/dist/enums/gql-paramtype.enum';
import { IsArray, IsObject, IsOptional, IsString } from 'class-validator';
import { ApiException } from '../../core/errors';
import { BulkBodyLoadTransformPipe } from './bulk-body-load-transform.pipe';
import { ReservedKeyValidationPipe } from './reserved-key-validation.pipe';

class NoteDTO {
	@IsOptional()
	@IsString()
	name?: string;

	@IsOptional()
	@IsObject()
	metadata?: Record<string, unknown>;

	@IsOptional()
	@IsArray()
	lines?: Record<string, unknown>[];
}

/** What a bulk route reads: the list sent, under the key the bulk pipe puts it in. */
class NoteListDTO {
	@IsArray()
	list?: Record<string, unknown>[];
}

type Outcome = 'kept' | 'lost';

/** By key name, what reaches the route when the key holds a value, and when it holds an empty one. */
type OutcomesByKey = ReadonlyMap<string, readonly [Outcome, Outcome]>;

const RESERVED_KEYS = ['toString', 'valueOf', 'hasOwnProperty', 'constructor', 'prototype', '__proto__'];

/** Where a key is sent: the JSON text holding it (so `__proto__` stays a key), the keys to its holder, its path. */
interface Position {
	readonly name: string;
	readonly json: (entry: string) => string;
	readonly holderPath: ReadonlyArray<string | number>;
	readonly shownPath: (key: string) => string;
}

const POSITIONS: readonly Position[] = [
	{
		name: 'at the top',
		json: (entry) => `{ "name": "Acme", ${entry} }`,
		holderPath: [],
		shownPath: (key) => key
	},
	{
		name: 'nested',
		json: (entry) => `{ "metadata": { "color": "blue", ${entry} } }`,
		holderPath: ['metadata'],
		shownPath: (key) => `metadata.${key}`
	},
	{
		name: 'in a list',
		json: (entry) => `{ "lines": [{ "sku": "A-1" }, { ${entry} }] }`,
		holderPath: ['lines', 1],
		shownPath: (key) => `lines[1].${key}`
	}
];

/** A value, and an empty one: the framework pipe keeps a `constructor` holding an empty value. */
const VALUES = ['"x"', 'null'];

/** What reaches the route, by key, for a value and for an empty one, through a pipe that hands back the value as sent. */
const LOST_WHEN_DELETED: OutcomesByKey = new Map([
	['toString', ['kept', 'kept']],
	['valueOf', ['kept', 'kept']],
	['hasOwnProperty', ['kept', 'kept']],
	['constructor', ['lost', 'kept']],
	['prototype', ['lost', 'lost']],
	['__proto__', ['lost', 'lost']]
]);

/** What reaches the route through a pipe that hands it the object it builds: none of the six names. */
const LOST_WHEN_BUILT: OutcomesByKey = new Map([
	['toString', ['lost', 'lost']],
	['valueOf', ['lost', 'lost']],
	['hasOwnProperty', ['lost', 'lost']],
	['constructor', ['lost', 'lost']],
	['prototype', ['lost', 'lost']],
	['__proto__', ['lost', 'lost']]
]);

/**
 * The pipe configurations the code uses (`@UseValidationPipe(...)`, `new ValidationPipe(...)`), and what reaches the
 * route through each when it validates the value against a class. The same at any depth.
 */
const CONFIGURATIONS: ReadonlyArray<[string, ValidationPipeOptions, OutcomesByKey]> = [
	['no options', {}, LOST_WHEN_DELETED],
	['whitelist', { whitelist: true }, LOST_WHEN_BUILT],
	['whitelist: false', { whitelist: false }, LOST_WHEN_BUILT],
	['transform', { transform: true }, LOST_WHEN_BUILT],
	['transform and whitelist', { transform: true, whitelist: true }, LOST_WHEN_BUILT],
	['whitelist and forbidNonWhitelisted', { whitelist: true, forbidNonWhitelisted: true }, LOST_WHEN_BUILT],
	[
		'transform, whitelist and forbidNonWhitelisted',
		{ transform: true, whitelist: true, forbidNonWhitelisted: true },
		LOST_WHEN_BUILT
	],
	[
		'transform, whitelist, forbidNonWhitelisted and forbidUnknownValues',
		{ transform: true, whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true },
		LOST_WHEN_BUILT
	]
];

/**
 * What a pipe is handed the value as: the parameter type the framework hands its pipes consumer (a number for a route's
 * body and query and for a resolver's arguments, a name of its own for a custom decorator) and the declared type.
 */
interface Target {
	readonly name: string;
	readonly paramtype: number | string;
	readonly metatype?: Type<unknown>;
	readonly isValidated: boolean;
}

const TARGETS: readonly Target[] = [
	{ name: 'a route body bound to a class', paramtype: RouteParamtypes.BODY, metatype: NoteDTO, isValidated: true },
	{ name: 'a route query bound to a class', paramtype: RouteParamtypes.QUERY, metatype: NoteDTO, isValidated: true },
	{ name: 'GraphQL arguments bound to a class', paramtype: GqlParamtype.ARGS, metatype: NoteDTO, isValidated: true },
	{
		name: 'an untyped body (object, interface, any)',
		paramtype: RouteParamtypes.BODY,
		metatype: Object,
		isValidated: false
	},
	{ name: 'a body bound to a list', paramtype: RouteParamtypes.BODY, metatype: Array, isValidated: false },
	{ name: 'a body with no declared type', paramtype: RouteParamtypes.BODY, isValidated: false },
	{ name: "a custom decorator's value bound to a class", paramtype: 'custom', metatype: NoteDTO, isValidated: false }
];

/** Runs pipes the way the framework runs them for a route or a resolver: through its pipes consumer, in order. */
function runChainAsFramework(pipes: PipeTransform[], value: unknown, target: Target, data?: string): Promise<unknown> {
	// The framework hands the consumer the numeric parameter type, which it turns into `body`, `query` or `custom`.
	const metadata = { type: target.paramtype, metatype: target.metatype, data } as unknown as ArgumentMetadata;
	return new PipesConsumer().apply(value, metadata, pipes);
}

function runAsFramework(pipe: PipeTransform, value: unknown, target: Target, data?: string): Promise<unknown> {
	return runChainAsFramework([pipe], value, target, data);
}

function holderAt(value: unknown, holderPath: ReadonlyArray<string | number>): unknown {
	let holder = value;
	for (const segment of holderPath) {
		if (typeof holder !== 'object' || holder === null) {
			return undefined;
		}
		holder = (holder as Record<string | number, unknown>)[segment];
	}
	return holder;
}

function outcomeAt(value: unknown, position: Position, key: string): Outcome {
	const holder = holderAt(value, position.holderPath);
	const isObjectHolder = typeof holder === 'object' && holder !== null;
	if (isObjectHolder && Object.prototype.hasOwnProperty.call(holder, key)) {
		return 'kept';
	}
	return 'lost';
}

/** The part of the request a refusal names for a target. */
function locationOf(target: Target): string {
	if (target.paramtype === RouteParamtypes.QUERY) {
		return 'query';
	}
	return 'body';
}

/** The refusal the pipe answered with, or what it handed on when it refused nothing. */
async function settle(
	pipe: PipeTransform,
	value: unknown,
	target: Target,
	data?: string
): Promise<{ handedOn?: unknown; refusal?: ApiException }> {
	try {
		return { handedOn: await runAsFramework(pipe, value, target, data) };
	} catch (error) {
		if (error instanceof ApiException) {
			return { refusal: error };
		}
		throw error;
	}
}

/**
 * The loss matrix: what the installed framework pipe lets reach the route, for each of the six names, sent at the top,
 * nested and in a list, with a value and with an empty one, per configuration and per kind of parameter; and the
 * reserved key pipe refusing exactly what the framework pipe loses, and handing on exactly what it hands on.
 */
describe('ReservedKeyValidationPipe', () => {
	describe.each(CONFIGURATIONS)('with %s', (_configuration, options, lostWithClass) => {
		it.each(TARGETS)('on $name, refuses exactly the keys the framework pipe loses', async (target) => {
			const expected: Record<string, Outcome> = {};
			const lostByFramework: Record<string, Outcome> = {};
			// 'lost' where the reserved key pipe refused the key, to read against what the framework pipe lost.
			const refused: Record<string, Outcome> = {};
			const differences: string[] = [];

			for (const key of RESERVED_KEYS) {
				for (const position of POSITIONS) {
					for (const [valueIndex, value] of VALUES.entries()) {
						const cell = `${key} ${position.name} with ${value}`;
						const json = position.json(`${JSON.stringify(key)}: ${value}`);
						let expectedOutcome: Outcome = 'kept';
						if (target.isValidated) {
							expectedOutcome = lostWithClass.get(key)?.[valueIndex] ?? 'kept';
						}
						expected[cell] = expectedOutcome;

						const handedOn = await runAsFramework(new ValidationPipe(options), JSON.parse(json), target);
						lostByFramework[cell] = outcomeAt(handedOn, position, key);

						const settled = await settle(new ReservedKeyValidationPipe(options), JSON.parse(json), target);
						refused[cell] = 'kept';
						if (settled.refusal) {
							refused[cell] = 'lost';
							const isNamed =
								JSON.stringify(settled.refusal.details) ===
								JSON.stringify({ key, path: position.shownPath(key), location: locationOf(target) });
							if (!isNamed) {
								differences.push(`${cell}: refused as ${JSON.stringify(settled.refusal.details)}`);
							}
						} else if (JSON.stringify(settled.handedOn) !== JSON.stringify(handedOn)) {
							differences.push(`${cell}: handed on ${JSON.stringify(settled.handedOn)}`);
						}
					}
				}
			}

			expect(lostByFramework).toEqual(expected);
			expect(refused).toEqual(lostByFramework);
			expect(differences).toEqual([]);
		});
	});

	it('names the key from the part the route reads, when it reads one part of the body', async () => {
		const target = TARGETS[0];
		const lines = JSON.parse('[{ "sku": "A-1" }, { "toString": "x" }]');

		const settled = await settle(new ReservedKeyValidationPipe({ transform: true }), lines, target, 'lines');

		expect(settled.refusal?.details).toEqual({ key: 'toString', path: 'lines[1].toString', location: 'body' });
	});

	it.each([
		['prototype', {}],
		['constructor', {}],
		['__proto__', {}],
		['prototype', { transform: true, whitelist: true }],
		['constructor', { transform: true, whitelist: true }],
		['__proto__', { transform: true, whitelist: true }]
	])(
		'hands on a clean value the route reads by the name %s, with %j, as the framework pipe does',
		async (name, options) => {
			const target = TARGETS[0];
			const sent = '{ "name": "Acme" }';

			const expected = await runAsFramework(new ValidationPipe(options), JSON.parse(sent), target, name);
			const settled = await settle(new ReservedKeyValidationPipe(options), JSON.parse(sent), target, name);

			expect(settled.refusal).toBeUndefined();
			expect(settled.handedOn).toEqual(expected);
		}
	);

	it('names a reserved key at the top of a value the route reads by name, under that name', async () => {
		const target = TARGETS[0];
		const payload = JSON.parse('{ "name": "Acme", "prototype": 1 }');

		const settled = await settle(new ReservedKeyValidationPipe({ transform: true }), payload, target, 'payload');

		expect(settled.refusal?.details).toEqual({ key: 'prototype', path: 'payload.prototype', location: 'body' });
	});

	describe('behind the bulk pipe, which puts the list sent under a list key of its own', () => {
		const bulkBody: Target = {
			name: 'a bulk route body',
			paramtype: RouteParamtypes.BODY,
			metatype: NoteListDTO,
			isValidated: true
		};
		const behindBulkPipe = (pipe: PipeTransform): PipeTransform[] => [new BulkBodyLoadTransformPipe(), pipe];

		it('names a key by its path in the list sent', async () => {
			const sent = JSON.parse('[{ "sku": "A-1" }, { "toString": "x" }]');
			const pipes = behindBulkPipe(new ReservedKeyValidationPipe({ transform: true }));

			const refused = runChainAsFramework(pipes, sent, bulkBody);

			await expect(refused).rejects.toHaveProperty('details', {
				key: 'toString',
				path: '[1].toString',
				location: 'body'
			});
		});

		it('names a list key of an object sent as sent', async () => {
			const sent = JSON.parse('{ "list": [{ "valueOf": 1 }] }');
			const pipes = behindBulkPipe(new ReservedKeyValidationPipe({ transform: true }));

			const refused = runChainAsFramework(pipes, sent, bulkBody);

			await expect(refused).rejects.toHaveProperty('details', {
				key: 'valueOf',
				path: 'list[0].valueOf',
				location: 'body'
			});
		});

		it('hands on a clean list under the list key, as the framework pipe does', async () => {
			const sent = '[{ "sku": "A-1" }, { "qty": 2 }]';
			const options = { transform: true };

			const expected = await runChainAsFramework(
				behindBulkPipe(new ValidationPipe(options)),
				JSON.parse(sent),
				bulkBody
			);
			const handedOn = await runChainAsFramework(
				behindBulkPipe(new ReservedKeyValidationPipe(options)),
				JSON.parse(sent),
				bulkBody
			);

			expect(handedOn).toBeInstanceOf(NoteListDTO);
			expect(handedOn).toEqual(expected);
		});
	});

	it('names a list key sent at the top of a body no bulk pipe wrapped by its own name', async () => {
		const target = { ...TARGETS[0], metatype: NoteListDTO };
		const sent = JSON.parse('{ "list": [{ "toString": "x" }] }');

		const settled = await settle(new ReservedKeyValidationPipe({ transform: true }), sent, target);

		expect(settled.refusal?.details).toEqual({ key: 'toString', path: 'list[0].toString', location: 'body' });
	});

	it('names a GraphQL argument by its name, in the body', async () => {
		const target = TARGETS[2];
		const input = JSON.parse('{ "metadata": { "hasOwnProperty": true } }');

		const settled = await settle(new ReservedKeyValidationPipe({ whitelist: true }), input, target, 'input');

		expect(settled.refusal?.getStatus()).toBe(400);
		expect(settled.refusal?.code).toBe('VALIDATION_RESERVED_KEY');
		expect(settled.refusal?.details).toEqual({
			key: 'hasOwnProperty',
			path: 'input.metadata.hasOwnProperty',
			location: 'body'
		});
	});

	it('validates an untyped body against the class the pipe expects, and refuses a key it would lose there', async () => {
		const untyped = TARGETS[3];
		const body = JSON.parse('{ "metadata": { "valueOf": 1 } }');

		const settled = await settle(
			new ReservedKeyValidationPipe({ expectedType: NoteDTO, whitelist: true }),
			body,
			untyped
		);

		expect(settled.refusal?.details).toEqual({ key: 'valueOf', path: 'metadata.valueOf', location: 'body' });
	});

	it('hands on a body without a reserved key exactly as the framework pipe does', async () => {
		const target = TARGETS[0];
		const sent =
			'{ "name": "Marie", "metadata": { "toStringValue": "a", "Constructor": 1 }, "lines": [{ "qty": 2 }] }';
		const options = { transform: true, whitelist: true };

		const expected = await runAsFramework(new ValidationPipe(options), JSON.parse(sent), target);
		const handedOn = await runAsFramework(new ReservedKeyValidationPipe(options), JSON.parse(sent), target);

		expect(handedOn).toBeInstanceOf(NoteDTO);
		expect(handedOn).toEqual(expected);
	});

	it('answers an invalid body with the refusal of the framework pipe', async () => {
		const target = TARGETS[0];
		const sent = '{ "name": 42 }';
		const options = { whitelist: true };

		const failureOf = (pipe: PipeTransform): Promise<BadRequestException | null> =>
			runAsFramework(pipe, JSON.parse(sent), target).then(
				() => null,
				(error: BadRequestException) => error
			);

		const expected = await failureOf(new ValidationPipe(options));
		const answered = await failureOf(new ReservedKeyValidationPipe(options));

		expect(answered).toBeInstanceOf(BadRequestException);
		expect(answered?.getResponse()).toEqual(expected?.getResponse());
	});
});
