import { Body, Controller, Get, HttpCode, Post, Query, Type, UsePipes, ValidationPipe } from '@nestjs/common';
import type { ValidationPipeOptions } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { IsObject, IsOptional, IsString } from 'class-validator';
import type { IncomingMessage } from 'node:http';
import * as request from 'supertest';
import { ApiExceptionFilter, DatabaseErrorFilter } from '../core/errors';
import { ReservedKeyValidationPipe } from '../shared/pipes/reserved-key-validation.pipe';
import { installBodyParsers } from './body-parsers';
import { refuseReservedDataKeys } from './reserved-data-keys.middleware';

const RESERVED_KEYS = ['toString', 'valueOf', 'hasOwnProperty', 'constructor', 'prototype', '__proto__'];

class NoteDTO {
	@IsOptional()
	@IsString()
	name?: string;

	@IsOptional()
	@IsObject()
	metadata?: Record<string, unknown>;
}

/** A body or a query a route reads without a class: an interface, `object`, `any`. */
interface UntypedNote {
	metadata?: object;
}

type ValidationPipeClass = new (options?: ValidationPipeOptions) => ValidationPipe;

/** What a route answers: the keys of the free-form object it was handed. */
function metadataKeysOf(received: UntypedNote): { keys: string[] } {
	return { keys: Object.keys(received.metadata ?? {}) };
}

/** The routes of the matrix, each reading its input as routes of the API do, with the validation pipe given. */
function controllersValidatingWith(Pipe: ValidationPipeClass): Type<unknown>[] {
	@Controller('notes')
	class NotesController {
		@Post('no-pipe')
		@HttpCode(200)
		withoutPipe(@Body() body: UntypedNote) {
			return metadataKeysOf(body);
		}

		@Post('untyped-body-behind-a-pipe')
		@HttpCode(200)
		@UsePipes(new Pipe({ transform: true, whitelist: true }))
		untypedBehindPipe(@Body() body: UntypedNote) {
			return metadataKeysOf(body);
		}

		@Post('pipe-without-options')
		@HttpCode(200)
		@UsePipes(new Pipe())
		withPipeWithoutOptions(@Body() body: NoteDTO) {
			return metadataKeysOf(body);
		}

		@Post('pipe-on-the-route')
		@HttpCode(200)
		@UsePipes(new Pipe({ transform: true, whitelist: true }))
		withPipeOnRoute(@Body() body: NoteDTO) {
			return metadataKeysOf(body);
		}

		@Post('pipe-on-the-body')
		@HttpCode(200)
		withPipeOnBody(@Body(new Pipe({ transform: true })) body: NoteDTO) {
			return metadataKeysOf(body);
		}

		@Get('no-pipe')
		listWithoutPipe(@Query() query: UntypedNote) {
			return metadataKeysOf(query);
		}

		@Get('pipe-on-the-route')
		@UsePipes(new Pipe({ transform: true, whitelist: true }))
		listWithPipeOnRoute(@Query() query: NoteDTO) {
			return metadataKeysOf(query);
		}
	}

	@Controller('validated-notes')
	@UsePipes(new Pipe({ whitelist: true }))
	class ValidatedNotesController {
		@Post()
		@HttpCode(200)
		create(@Body() body: NoteDTO) {
			return metadataKeysOf(body);
		}
	}

	return [NotesController, ValidatedNotesController];
}

/** Keeps the body bytes as sent, with the charset the parser read them with, as bootstrap keeps them. */
function keepRawBody(
	incoming: IncomingMessage & { rawBody?: Buffer; rawBodyCharset?: string },
	_response: unknown,
	buffer: Buffer,
	charset?: string
): void {
	if (buffer.length) {
		incoming.rawBody = buffer;
		incoming.rawBodyCharset = charset;
	}
}

/** An application with the parsers and error filters bootstrap mounts, and the request step when asked for. */
async function applicationWith(Pipe: ValidationPipeClass, withRequestStep: boolean): Promise<NestExpressApplication> {
	const moduleRef = await Test.createTestingModule({ controllers: controllersValidatingWith(Pipe) }).compile();
	const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
	app.set('query parser', 'extended');
	installBodyParsers(app, { graphqlPath: '/graphql', env: {}, verify: keepRawBody });
	if (withRequestStep) {
		app.use(refuseReservedDataKeys());
	}
	app.useGlobalFilters(new DatabaseErrorFilter(app.getHttpAdapter()));
	app.useGlobalFilters(new ApiExceptionFilter(app.getHttpAdapter()));
	await app.init();
	return app;
}

type Transport = 'json' | 'form' | 'query';

/** Sends a free-form object holding the key, as JSON text (so `__proto__` stays a key), a form or a query string. */
function sendKey(app: NestExpressApplication, path: string, transport: Transport, key: string): request.Test {
	const server = app.getHttpServer();
	const fields = `metadata[color]=blue&metadata[${key}]=x`;
	if (transport === 'query') {
		return request(server).get(`${path}?${fields}`);
	}
	if (transport === 'form') {
		return request(server).post(path).type('form').send(fields);
	}
	const json = `{ "metadata": { "color": "blue", ${JSON.stringify(key)}: "x" } }`;
	return request(server).post(path).set('Content-Type', 'application/json').send(json);
}

const EVERY_KEY = RESERVED_KEYS;
const ALL_BUT_PROTO = RESERVED_KEYS.filter((key) => key !== '__proto__');
const KEPT_BY_A_PIPE_WITHOUT_OPTIONS = ['toString', 'valueOf', 'hasOwnProperty'];
const NO_KEY: string[] = [];

/**
 * The loss matrix of the routes: what reaches a route with the installed framework pipe and parsers, per route and
 * per way of sending the key. The JSON parser keeps all six names; the query and form parsers drop `__proto__`.
 */
const KEPT_TODAY: ReadonlyArray<[string, Transport, readonly string[]]> = [
	['/notes/no-pipe', 'json', EVERY_KEY],
	['/notes/no-pipe', 'form', ALL_BUT_PROTO],
	['/notes/no-pipe', 'query', ALL_BUT_PROTO],
	['/notes/untyped-body-behind-a-pipe', 'json', EVERY_KEY],
	['/notes/untyped-body-behind-a-pipe', 'form', ALL_BUT_PROTO],
	['/notes/pipe-without-options', 'json', KEPT_BY_A_PIPE_WITHOUT_OPTIONS],
	['/notes/pipe-without-options', 'form', KEPT_BY_A_PIPE_WITHOUT_OPTIONS],
	['/notes/pipe-on-the-route', 'json', NO_KEY],
	['/notes/pipe-on-the-route', 'form', NO_KEY],
	['/notes/pipe-on-the-route', 'query', NO_KEY],
	['/notes/pipe-on-the-body', 'json', NO_KEY],
	['/notes/pipe-on-the-body', 'form', NO_KEY],
	['/validated-notes', 'json', NO_KEY],
	['/validated-notes', 'form', NO_KEY]
];

type Outcome = 'kept' | 'lost';

function outcomeOf(keys: readonly string[], key: string): Outcome {
	if (keys.includes(key)) {
		return 'kept';
	}
	return 'lost';
}

/** What the branch answered, read against what the route was handed before. */
function answerOf(response: request.Response, keysToday: readonly string[]): string {
	const isRefusal = response.status === 400 && response.body.code === 'VALIDATION_RESERVED_KEY';
	if (isRefusal) {
		return 'refused';
	}
	const isSameAsToday = JSON.stringify(response.body.keys) === JSON.stringify(keysToday);
	if (isSameAsToday) {
		return 'handed on as before';
	}
	return `answered ${response.status} ${JSON.stringify(response.body)}`;
}

/**
 * The same routes, once with the framework pipe and no request step (as on develop), once with the reserved key pipe
 * and the request step (as bootstrap mounts them now): a key is refused exactly where it was lost, and everything else
 * reaches the route as before.
 */
describe('reserved keys, route by route', () => {
	let before: NestExpressApplication;
	let after: NestExpressApplication;

	beforeAll(async () => {
		before = await applicationWith(ValidationPipe, false);
		after = await applicationWith(ReservedKeyValidationPipe, true);
	});

	afterAll(async () => {
		await before?.close();
		await after?.close();
	});

	it.each(KEPT_TODAY)(
		'%s by %s keeps what the matrix says, and refuses exactly the rest',
		async (path, transport, kept) => {
			const expectedToday: Record<string, Outcome> = {};
			const today: Record<string, Outcome> = {};
			const expectedNow: Record<string, string> = {};
			const now: Record<string, string> = {};

			for (const key of RESERVED_KEYS) {
				expectedToday[key] = outcomeOf(kept, key);
				const responseToday = await sendKey(before, path, transport, key).expect(200);
				const keysToday: string[] = responseToday.body.keys;
				today[key] = outcomeOf(keysToday, key);

				expectedNow[key] = 'handed on as before';
				if (today[key] === 'lost') {
					expectedNow[key] = 'refused';
				}
				now[key] = answerOf(await sendKey(after, path, transport, key), keysToday);
			}

			expect(today).toEqual(expectedToday);
			expect(now).toEqual(expectedNow);
		}
	);
});
