import { Body, Controller, Get, HttpCode, Post, Query, UsePipes } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { IsObject, IsOptional, IsString } from 'class-validator';
import * as request from 'supertest';
import { ApiExceptionFilter, DatabaseErrorFilter } from '../core/errors';
import { ReservedKeyValidationPipe } from '../shared/pipes/reserved-key-validation.pipe';
import { installBodyParsers } from './body-parsers';
import { RESERVED_KEY_CHECK_EXEMPT_ROUTES, refuseReservedDataKeys } from './reserved-data-keys.middleware';

/** A browser origin the application allows. */
const ALLOWED_ORIGIN = 'https://app.example.com';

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

/** One path of each route the check leaves alone, as a sender reaches it. */
const EXEMPT_PATHS = [
	'/api/billing/webhook',
	'/api/public/invoice-payments/4b1d7c1e-2f7a-4c55-9a3e-0d6f1c2b3a4d/notifications',
	'/api/integration/acme-tracker/webhook',
	'/api/integration/acme-tracker/webhook/4b1d7c1e',
	'/api/integration/ever-works/webhooks/4b1d7c1e',
	'/api/integration/acme-tracker/installed',
	'/api/integration/acme-tracker/uninstalled',
	'/api/integration/acme-tracker/issue-created',
	'/api/integration/acme-tracker/issue-updated',
	'/api/integration/acme-tracker/issue-deleted',
	'/api/chat/hooks/acme_token',
	'/api/plugins/docs/inbound-email',
	'/api/inbox/inbound/acme-mail/4b1d7c1e',
	'/api/inbox/inbound/acme-mail/4b1d7c1e/mime',
	'/api/offline-sync/batches'
];

/** Paths next to an exempt route that a signed-in client calls, which stay checked. */
const NEAR_PATHS = [
	'/api/integration/acme-tracker/4b1d7c1e/webhook',
	'/api/public/invoice-payments/invoice/1/acme/checkout',
	'/api/integration/acme-automation/webhooks',
	'/api/integration/acme-automation/webhooks/4b1d7c1e'
];

class NoteDTO {
	@IsOptional()
	@IsString()
	name?: string;

	@IsOptional()
	@IsObject()
	metadata?: Record<string, unknown>;
}

/** Answers what the route was handed, the way a route reads a body. */
@Controller()
class EchoController {
	@Post(['/api/notes', ...EXEMPT_PATHS, ...NEAR_PATHS])
	@HttpCode(200)
	echo(@Body() body: unknown): { body: unknown } {
		return { body };
	}

	@Post('/graphql')
	@HttpCode(200)
	graphql(@Body() body: unknown): { data: unknown } {
		return { data: body };
	}

	@Get(['/api/notes', ...EXEMPT_PATHS])
	list(@Query() query: unknown): { query: unknown } {
		return { query };
	}

	@Post('/api/validated-notes')
	@HttpCode(200)
	@UsePipes(new ReservedKeyValidationPipe({ transform: true, whitelist: true }))
	create(@Body() body: NoteDTO): { body: unknown } {
		return { body };
	}

	@Get('/api/validated-notes')
	@UsePipes(new ReservedKeyValidationPipe({ transform: true, whitelist: true }))
	search(@Query() query: NoteDTO): { query: unknown } {
		return { query };
	}
}

/**
 * The step in front of every route that refuses a key the API cannot keep. A real application, with the body parsers,
 * CORS and the two error filters mounted as bootstrap mounts them, so the refusal is asserted in the error envelope
 * every client reads.
 */
describe('refuseReservedDataKeys', () => {
	let app: NestExpressApplication;

	beforeAll(async () => {
		const moduleRef = await Test.createTestingModule({ controllers: [EchoController] }).compile();
		app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
		app.set('query parser', 'extended');
		installBodyParsers(app, { graphqlPath: '/graphql', env: {}, verify: keepRawBody });
		app.enableCors({ origin: [ALLOWED_ORIGIN], credentials: true });
		app.use(refuseReservedDataKeys());
		app.useGlobalFilters(new DatabaseErrorFilter(app.getHttpAdapter()));
		app.useGlobalFilters(new ApiExceptionFilter(app.getHttpAdapter()));
		await app.init();
	});

	afterAll(() => app?.close());

	/** Sends the JSON text exactly as written, so a `__proto__` key reaches the API as a key. */
	const postJson = (path: string, json: string) =>
		request(app.getHttpServer()).post(path).set('Content-Type', 'application/json').send(json);

	it('refuses a free-form object holding toString with a 400 that names the key, where the pipe would drop it', async () => {
		const response = await postJson(
			'/api/validated-notes',
			'{ "name": "Acme", "metadata": { "toString": "x" } }'
		).expect(400);

		expect(response.body).toMatchObject({
			statusCode: 400,
			error: 'Bad Request',
			code: 'VALIDATION_RESERVED_KEY',
			details: { key: 'toString', path: 'metadata.toString', location: 'body' },
			path: '/api/validated-notes'
		});
		expect(response.body.message).toContain('"toString"');
		expect(response.body.message).toContain('metadata.toString');
	});

	it('passes a free-form object holding toString to a route with no validation pipe, which keeps it', async () => {
		const sent = '{ "name": "Acme", "metadata": { "toString": "x", "constructor": "y", "__proto__": { "a": 1 } } }';

		const response = await postJson('/api/notes', sent).expect(200);

		expect(response.body).toEqual({ body: JSON.parse(sent) });
	});

	it('answers the refusal with the CORS headers of an allowed browser origin, so the page can read it', async () => {
		const response = await postJson('/api/validated-notes', '{ "metadata": { "toString": "x" } }')
			.set('Origin', ALLOWED_ORIGIN)
			.expect(400);

		expect(response.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);
		expect(response.headers['access-control-allow-credentials']).toBe('true');
		expect(response.body.code).toBe('VALIDATION_RESERVED_KEY');
	});

	it.each(['toString', 'valueOf', 'hasOwnProperty', 'constructor', 'prototype', '__proto__'])(
		'refuses the key %s sent in a list of the body',
		async (key) => {
			const response = await postJson(
				'/api/validated-notes',
				`{ "lines": [{ "sku": "A-1", "options": { "${key}": 1 } }] }`
			).expect(400);

			expect(response.body.code).toBe('VALIDATION_RESERVED_KEY');
			expect(response.body.details).toEqual({ key, path: `lines[0].options.${key}`, location: 'body' });
		}
	);

	it('refuses a __proto__ key sent at the top of a raw JSON text', async () => {
		const response = await postJson('/api/validated-notes', '{ "__proto__": { "isAdmin": true } }').expect(400);

		expect(response.body.details).toEqual({ key: '__proto__', path: '__proto__', location: 'body' });
	});

	it('names a deep key by the last keys of its path, in the message and the details alike', async () => {
		const depth = 10_000;
		const sent = `{ "rows": ${'['.repeat(depth)}{ "toString": 1 }${']'.repeat(depth)} }`;
		const path = `...${'[0]'.repeat(19)}.toString`;

		const response = await postJson('/api/validated-notes', sent).expect(400);

		expect(response.body.details).toEqual({ key: 'toString', path, location: 'body' });
		expect(response.body.message).toContain(` at ${path} `);
	});

	it('refuses the key in a form body too', async () => {
		const response = await request(app.getHttpServer())
			.post('/api/validated-notes')
			.type('form')
			.send('name=Acme&metadata[valueOf]=2')
			.expect(400);

		expect(response.body.details).toEqual({ key: 'valueOf', path: 'metadata.valueOf', location: 'body' });
	});

	it('refuses a __proto__ field of a form body, which the form parser alone would drop', async () => {
		const response = await request(app.getHttpServer())
			.post('/api/notes')
			.type('form')
			.send('name=Acme&metadata[__proto__][isAdmin]=true')
			.expect(400);

		expect(response.body.details).toEqual({
			key: '__proto__',
			path: 'metadata[__proto__][isAdmin]',
			location: 'body'
		});
	});

	it('reads the field names of a Latin-1 form in Latin-1, as the form parser does', async () => {
		const response = await request(app.getHttpServer())
			.post('/api/notes')
			.set('Content-Type', 'application/x-www-form-urlencoded; charset=iso-8859-1')
			.send('caf%E9[%5F%5Fproto%5F%5F]=1')
			.expect(400);

		expect(response.body.details).toEqual({ key: '__proto__', path: 'café[__proto__]', location: 'body' });
	});

	it('passes an ordinary form body to the route unchanged', async () => {
		const response = await request(app.getHttpServer())
			.post('/api/notes')
			.type('form')
			.send('name=Acme&note=toString%20and%20constructor&metadata[color]=blue')
			.expect(200);

		expect(response.body).toEqual({
			body: { name: 'Acme', note: 'toString and constructor', metadata: { color: 'blue' } }
		});
	});

	it('passes an ordinary body to the route unchanged', async () => {
		const body = {
			name: 'Marie',
			email: 'marie@example.com',
			tags: ['toString', 'constructor'],
			metadata: { color: '#fff', rows: [{ sku: 'A-1', qty: 2 }], toStringValue: 'kept' }
		};

		const response = await request(app.getHttpServer()).post('/api/notes').send(body).expect(200);

		expect(response.body).toEqual({ body });
	});

	it('passes GraphQL variables holding the key, which a resolver that does not validate them keeps', async () => {
		const body = {
			query: 'mutation Save($input: NoteInput!) { saveNote(input: $input) { id } }',
			variables: { input: { metadata: JSON.parse('{ "hasOwnProperty": true }') } }
		};

		const response = await request(app.getHttpServer()).post('/graphql').send(body).expect(200);

		expect(response.body).toEqual({ data: body });
	});

	it('passes an ordinary GraphQL request unchanged', async () => {
		const body = { query: 'query Note($id: ID!) { note(id: $id) { id } }', variables: { id: '4b1d7c1e' } };

		const response = await request(app.getHttpServer()).post('/graphql').send(body).expect(200);

		expect(response.body).toEqual({ data: body });
	});

	it('refuses a __proto__ key in a query string, which the query parser drops, naming the parameter as it was sent', async () => {
		const response = await request(app.getHttpServer())
			.get('/api/notes?search=Acme&where[metadata][__proto__]=1')
			.expect(400);

		expect(response.body.code).toBe('VALIDATION_RESERVED_KEY');
		expect(response.body.details).toEqual({
			key: '__proto__',
			path: 'where[metadata][__proto__]',
			location: 'query'
		});
	});

	it.each(['toString', 'valueOf', 'hasOwnProperty', 'constructor', 'prototype'])(
		'passes the key %s in a query string to a route that reads it without a validation pipe',
		async (key) => {
			const response = await request(app.getHttpServer())
				.get(`/api/notes?search=Acme&where[metadata][${key}]=1`)
				.expect(200);

			expect(Object.keys(response.body.query.where.metadata)).toEqual([key]);
		}
	);

	it.each(['toString', 'valueOf', 'hasOwnProperty', 'constructor', 'prototype'])(
		'refuses the key %s in a query string a route validates, which the pipe would drop',
		async (key) => {
			const response = await request(app.getHttpServer())
				.get(`/api/validated-notes?name=Acme&metadata[${key}]=1`)
				.expect(400);

			expect(response.body.code).toBe('VALIDATION_RESERVED_KEY');
			expect(response.body.details).toEqual({ key, path: `metadata.${key}`, location: 'query' });
		}
	);

	it('refuses an encoded __proto__ parameter, which the query parser alone would drop', async () => {
		const response = await request(app.getHttpServer())
			.get('/api/notes?%5F%5Fproto%5F%5F%5BisAdmin%5D=true')
			.expect(400);

		expect(response.body.details).toEqual({ key: '__proto__', path: '__proto__[isAdmin]', location: 'query' });
	});

	it('passes an ordinary query to the route unchanged', async () => {
		const response = await request(app.getHttpServer())
			.get('/api/notes?where[organizationId]=4b1d7c1e&relations[0]=tags&order[createdAt]=DESC&search=toString')
			.expect(200);

		expect(response.body).toEqual({
			query: {
				where: { organizationId: '4b1d7c1e' },
				relations: ['tags'],
				order: { createdAt: 'DESC' },
				search: 'toString'
			}
		});
	});

	it('leaves the query string of an exempt route alone', async () => {
		await request(app.getHttpServer()).get('/api/billing/webhook?__proto__[isAdmin]=true').expect(200);
	});

	it.each(EXEMPT_PATHS)('leaves %s, whose sender cannot rename a key, receiving the body as sent', async (path) => {
		const sent =
			'{ "toString": "a", "data": { "constructor": { "prototype": 1 }, "__proto__": { "valueOf": 2 } } }';

		const response = await postJson(`${path}?__proto__[isAdmin]=true`, sent).expect(200);

		expect(response.body).toEqual({ body: JSON.parse(sent) });
	});

	it('leaves an exempt route alone whatever the case of its path', async () => {
		await postJson('/API/Billing/Webhook?__proto__[isAdmin]=true', '{ "constructor": 1 }').expect(200);
	});

	it.each(NEAR_PATHS)('still checks %s, next to an exempt route', async (path) => {
		const response = await postJson(`${path}?__proto__[isAdmin]=true`, '{ "name": "Acme" }').expect(400);

		expect(response.body.code).toBe('VALIDATION_RESERVED_KEY');
	});

	it('has a path above for every exempt route', () => {
		const exemptRoutesReached = RESERVED_KEY_CHECK_EXEMPT_ROUTES.filter((route) => {
			const pattern = new RegExp(`^${route.replace(/\*/g, '[^/]+')}(/|$)`);
			return EXEMPT_PATHS.some((path) => pattern.test(path));
		});

		expect(exemptRoutesReached).toEqual(RESERVED_KEY_CHECK_EXEMPT_ROUTES);
	});
});

/**
 * Where bootstrap mounts the step. After the body parsers, so there is a body to read, and after CORS and helmet, so a
 * browser on an allowed origin can read the 400 instead of a CORS failure.
 */
describe('the reserved key check in bootstrap', () => {
	const source = readFileSync(join(__dirname, 'index.ts'), 'utf8');
	const mount = 'app.use(refuseReservedDataKeys())';
	const mountAt = source.indexOf(mount);

	it('is mounted once', () => {
		expect(mountAt).toBeGreaterThan(-1);
		expect(source.indexOf(mount, mountAt + mount.length)).toBe(-1);
	});

	it.each(['installBodyParsers(app', 'app.enableCors(', 'helmet({'])('is mounted after %s', (code) => {
		const lastAt = source.lastIndexOf(code);

		expect(lastAt).toBeGreaterThan(-1);
		expect(lastAt).toBeLessThan(mountAt);
	});
});
