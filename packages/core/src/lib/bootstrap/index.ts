import * as v8 from 'v8';

function logMemoryLimit() {
	const heapStats = v8.getHeapStatistics();
	const heapSizeLimit = heapStats.heap_size_limit;
	console.log(`Heap size limit: ${heapSizeLimit / 1024 / 1024} MB`);
}

logMemoryLimit();

// Note: below code can't be moved to other places because it has to be executed first, before we load any other modules!

import tracer from './tracer';

/**
 * Start tracing using if OTEL is enabled.
 */
export function startTracing(): void {
	if (process.env.OTEL_ENABLED === 'true' && tracer) {
		// Start tracing
		tracer.start();
		console.log('OTEL Tracing started');
	} else {
		console.log('OTEL Tracing not enabled');
	}
}

startTracing(); // Start tracing if OTEL is enabled.

// import * as csurf from 'csurf';
import { ConflictException, INestApplication, Logger, Type } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { EventSubscriber, MikroORM, RequestContext } from '@mikro-orm/core';
import { useContainer } from 'class-validator';
import helmet from 'helmet';
import * as chalk from 'chalk';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { graphqlEndpointPath, installBodyParsers } from './body-parsers';
import { refuseReservedDataKeys } from './reserved-data-keys.middleware';
import { IncomingMessage } from 'node:http';
import { EntitySubscriberInterface } from 'typeorm';
import { ApplicationPluginConfig } from '@gauzy/common';
import { getConfig, defineConfig, environment } from '@gauzy/config';
import {
	getEntitiesFromPlugins,
	getMigrationsFromPlugins,
	getPluginConfigurations,
	getSubscribersFromPlugins,
	isDynamicModule,
	orderPluginMigrations
} from '@gauzy/plugin';
import { MultiORMEnum, getORMType } from '../core/utils';
import {
	ApiExceptionFilter,
	DatabaseErrorFilter,
	ErrorOccurrenceReporter,
	resolveErrorOccurrenceSink
} from '../core/errors';
import { RequestContextMiddleware } from '../core/context';
import { coreEntities } from '../core/entities';
import { coreSubscribers } from '../core/entities/subscribers';
import { ensureDatabaseExists } from '../database/provision';
import { registerMikroOrmCustomFields, registerTypeOrmCustomFields } from '../core/entities/custom-entity-fields';
import { AuthGuard } from '../shared/guards';
import { ValidatorModule } from '../shared/validators/validator.module';
import { CachedValidatorContainer } from '../shared/validators/cached-validator-container';
import { AppService } from '../app/app.service';
import { AppModule } from '../app/app.module';
import { configureRedisSession } from './redis-store';
import { setupSwagger } from './swagger';
import { applyKeepAliveTimeouts, resolveKeepAliveTimeout } from './server-timeouts';
import { resolveTrustProxy } from './trust-proxy';
import { validateApplicationSecrets } from './validate-secrets';
import { createPerfMetricsMiddleware, instrumentPg, isPerfMetricsEnabled, startEventLoopMonitor } from './perf-metrics';
import { resolveLogLevels } from './log-levels';
import { memoizeRequestQuery } from './request-query-memo';
import { createResponseCompression, resolveResponseCompression } from './response-compression';
import { applyClassValidatorMetadataPatches } from '../shared/validators/class-validator-metadata.patches';
import { applyClassTransformerMetadataPatches } from '../core/interceptors/class-transformer-metadata.patches';
import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';
import { EmbedAllowedOriginService } from '../embed/embed-allowed-origin.service';
import { createEmbedCorsDelegate } from '../embed/embed-cors';
import { isEmbedEnabled } from '../embed/embed.utils';

/**
 * Bootstrap the NestJS application, configuring various settings and initializing the server.
 *
 * @param pluginConfig - Optional plugin configuration.
 * @returns A promise that resolves to the initialized NestJS application.
 */
export async function bootstrap(pluginConfig?: Partial<ApplicationPluginConfig>): Promise<INestApplication> {
	console.time(chalk.yellow('✔ Total Application Bootstrap Time'));

	// Fail fast (in real production) or warn (dev/demo) if auth/session secrets are unset or default.
	validateApplicationSecrets();

	// Per-request library work that only depends on boot-time decorators: see the two modules.
	applyClassValidatorMetadataPatches();
	applyClassTransformerMetadataPatches();

	// Pre-bootstrap the application configuration
	const config = await preBootstrapApplicationConfig(pluginConfig);

	// Under DB_ORM=mikro-orm the custom entity fields have to reach MikroORM before it discovers the entities,
	// which it does while the Nest application below is created. Registered after that, they sat in metadata
	// MikroORM never read again, so every read or write of a plugin's custom field failed on MikroORM — the
	// GitHub plugin's `OrganizationProject.customFields.repository` included ("property 'repository' does not
	// exist in embeddable 'MikroOrmOrganizationProjectEntityCustomFields'"). Under TypeORM (production) the
	// registration stays exactly where it was, after the application is created.
	const registerMikroOrmCustomFieldsFirst = getORMType() === MultiORMEnum.MikroORM;
	if (registerMikroOrmCustomFieldsFirst) {
		await registerMikroOrmCustomFields(config);
	}

	// Import the BootstrapModule dynamically
	console.time(chalk.yellow('✔ Import BootstrapModule Time'));
	const { BootstrapModule } = await import('./bootstrap.module');
	console.timeEnd(chalk.yellow('✔ Import BootstrapModule Time'));

	// Create the NestJS application
	console.time(chalk.yellow('✔ Create NestJS Application Time'));
	const app = await NestFactory.create<NestExpressApplication>(BootstrapModule, {
		logger: resolveLogLevels(process.env.LOG_LEVEL), // LOG_LEVEL, every level when unset (see ./log-levels.ts)
		bufferLogs: environment.isElectron ? false : true // Buffer logs to avoid loss during startup // set to false when is electron
	});
	console.timeEnd(chalk.yellow('✔ Create NestJS Application Time'));

	// Set query parser to extended (In Express v5, query parameters are no longer parsed using the qs library by default.)
	app.set('query parser', 'extended');
	// Express 5 parses `req.query` on every read; once per request is enough (see ./request-query-memo.ts).
	memoizeRequestQuery(app.getHttpAdapter().getInstance());

	// Opt-in request performance instrumentation (off unless API_PERF_METRICS / API_SERVER_TIMING /
	// API_SLOW_REQUEST_LOG_MS / API_EVENT_LOOP_MONITOR_MS is set — see ./perf-metrics.ts). Registered before every
	// other middleware, so the session store, body parsing and authentication are all inside the measured time.
	if (isPerfMetricsEnabled()) {
		instrumentPg();
		app.use(createPerfMetricsMiddleware({ logger: new Logger('PerfMetrics') }));
	}
	if (process.env.API_EVENT_LOOP_MONITOR_MS) {
		instrumentPg();
		startEventLoopMonitor({ logger: new Logger('EventLoopMonitor') });
	}

	// Register custom entity fields for Mikro ORM (under DB_ORM=mikro-orm they were registered above,
	// before MikroORM discovered the entities)
	if (!registerMikroOrmCustomFieldsFirst) {
		await registerMikroOrmCustomFields(config);
	}

	// Enable Express behind proxies (https://expressjs.com/en/guide/behind-proxies.html).
	//
	// This used to be an unconditional `true`, which trusts the whole X-Forwarded-For chain: `req.ip`
	// then resolves to whatever the CLIENT put at the head of that header, so the login rate limiter
	// keyed on it handed out a fresh bucket per request (GHSA-86mw-2crg-vmhc). The hop count is now
	// operator-configurable via TRUST_PROXY and defaults to one hop.
	app.set('trust proxy', resolveTrustProxy(process.env.TRUST_PROXY));

	// Starts listening for shutdown hooks
	app.enableShutdownHooks();

	// This will lock all routes and make them accessible by authenticated users only.
	const reflector = app.get(Reflector);
	app.useGlobalGuards(new AuthGuard(reflector));

	// Configure Sentry for error tracking, if applicable
	const { sentry } = environment;
	if (sentry && sentry.dsn && config.logger) {
		app.useLogger(config.logger); // Use Sentry logger
		// The Sentry logger is a ConsoleLogger with every level enabled by default: give it LOG_LEVEL's levels too.
		(config.logger as { setLogLevels?: (levels: string[]) => void }).setLogLevels?.(resolveLogLevels(process.env.LOG_LEVEL));
	} else {
		// Handle uncaught exceptions and unhandled rejections
		process.on('uncaughtException', handleUncaughtException);
		process.on('unhandledRejection', handleUnhandledRejection);
	}

	// Set JSON and URL-encoded body parsers with a size limit.
	//
	// The `verify` hook stashes the raw request bytes on `request.rawBody`. Webhook receivers that
	// verify an HMAC signature MUST hash exactly what the sender hashed, and `JSON.stringify(body)`
	// is not that: key order, whitespace and number/unicode formatting all survive the wire but not
	// a parse/re-serialize round trip. Without this, the Documents inbound-email adapter silently
	// fell back to re-serialized JSON, which happens to work only when the sender canonicalizes its
	// body the same way Node does — i.e. not with a real mail provider.
	//
	// Cost is one Buffer reference per request; the buffer already exists, so nothing is copied.
	// The charset the parser read the bytes with goes beside them, so the reserved key check reads a form's field
	// names as the parser read them.
	const captureRawBody = (
		request: IncomingMessage & { rawBody?: Buffer; rawBodyCharset?: string },
		_response: unknown,
		buffer: Buffer,
		charset?: string
	) => {
		if (buffer?.length) {
			request.rawBody = buffer;
			request.rawBodyCharset = charset;
		}
	};
	// 50 MB for every route, and a ceiling of its own for the GraphQL endpoint, whose body is parsed and validated
	// before authentication (SEC-C-03).
	for (const warning of installBodyParsers(app, {
		graphqlPath: graphqlEndpointPath(config.apiConfigOptions?.graphqlConfigOptions?.path),
		env: process.env,
		verify: captureRawBody
	})) {
		console.warn(`[GraphQL] ${warning}`);
	}

	// Enable CORS with specific settings
	// In production, ALLOWED_ORIGINS should be set to a comma-separated list of trusted origins.
	// Using origin: '*' with credentials: true violates the CORS spec and is insecure.
	const allowedOrigins = process.env.ALLOWED_ORIGINS
		? process.env.ALLOWED_ORIGINS.split(',')
				.map((o) => o.trim())
				.filter(Boolean)
		: undefined;

	// Treat an empty array the same as undefined (no valid origins specified)
	const validOrigins = allowedOrigins?.length ? allowedOrigins : undefined;

	// Compute once — used for CORS warnings and Helmet CSP
	const isProduction = process.env.NODE_ENV === 'production';

	if (!validOrigins) {
		const level = isProduction ? 'WARN' : 'INFO';
		console[isProduction ? 'warn' : 'log'](
			`[${level}] ALLOWED_ORIGINS is not set. CORS will allow all origins ("*"). ` +
				`In production, set ALLOWED_ORIGINS to a comma-separated list of trusted origins ` +
				`(e.g. "https://app.example.com,https://admin.example.com") for secure CORS handling.`
		);
	}

	const corsOptions: CorsOptions = {
		origin: validOrigins ? createCorsOriginCallback(validOrigins) : '*',
		credentials: !!validOrigins, // Only enable credentials when origins are explicitly specified
		methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'].join(','),
		allowedHeaders: [
			'Authorization',
			'Language',
			'Tenant-Id',
			'Organization-Id',
			'X-Requested-With',
			'X-Auth-Token',
			'X-HTTP-Method-Override',
			// Lets a browser client opt a response out of compression (see ./response-compression.ts).
			'X-No-Compression',
			'Content-Type',
			'Content-Language',
			'Accept',
			'Accept-Language',
			'Observe',
			// A machine caller authenticates with a key pair rather than a bearer token, and a caller
			// that works on behalf of one sales surface states which.
			'X-APP-ID',
			'X-API-KEY',
			'X-Channel-Id',
			// A first-party app names itself ("Ever Teams") so the sessions list can tell it from the other apps of
			// the same API (ever-co/ever-gauzy#11983). Informational: nothing is decided on it.
			'X-Client-App',
			// Retry-safe writes and conditional updates.
			'Idempotency-Key',
			'If-Match',
			// A conditional read states the version it already has.
			'If-None-Match',
			// A guest cart is read by its token in a header, never in the URL (`GET /carts/by-token`).
			'X-Cart-Token',
			// TASK 9 (improvement roadmap) — Unified Observability and Correlation IDs: lets a
			// cross-origin browser client send its own correlation id (`RequestContextMiddleware`
			// already trusted it server-side; this only affects whether the BROWSER is allowed to
			// set the header on the request).
			'X-Correlation-Id'
		].join(', '),
		// A response header is invisible to browser JS unless explicitly exposed (CORS's own
		// default allowlist is a handful of simple headers, and this isn't one) — without this, a
		// cross-origin caller that did NOT send its own `x-correlation-id` had a value written to the
		// response but no way to read it back via `fetch`/`XMLHttpRequest`.
		exposedHeaders: ['X-Correlation-Id']
	};

	// The sites an organization allows to embed its timer (embed allowed origins) get CORS answers for the timer routes
	// too, while embeds are on and ALLOWED_ORIGINS is set (unset, every origin is already answered).
	if (validOrigins && isEmbedEnabled()) {
		app.enableCors(createEmbedCorsDelegate(corsOptions, validOrigins, app.get(EmbedAllowedOriginService, { strict: false })));
	} else {
		app.enableCors(corsOptions);
	}

	// TODO: enable csurf is not good idea because it was deprecated.
	// Maybe review https://github.com/Psifi-Solutions/csrf-csrf as alternative?
	// As explained on the csurf middleware page https://github.com/expressjs/csurf#csurf,
	// the csurf module requires either a session middleware or cookie-parser to be initialized first.
	// app.use(csurf());

	// We use sessions for Passport Auth
	// For production we use RedisStore
	// https://github.com/tj/connect-redis

	// Configure Redis or in-memory sessions
	await configureRedisSession(app);

	// Use helmet for security headers — relax CSP in non-production to avoid blocking Swagger/Scalar UI
	app.use(
		helmet({
			contentSecurityPolicy: isProduction
				? undefined // use Helmet's strict default CSP in production
				: false, // disable CSP in dev/stage so Swagger/Scalar inline scripts work
			crossOriginResourcePolicy: {
				// Prod default: same-site lets *.gauzy.co (e.g. app.gauzy.co) embed API-served assets like
				// /public icons, while still blocking third-party origins; relaxed in dev/stage — resources
				// served from API. Overridable because a deployment may legitimately serve its API and web
				// app from two DIFFERENT sites (e.g. *.onrender.com, a public suffix), where 'same-site'
				// would block every API-served image.
				policy: resolveCorpPolicy(process.env.CORP_POLICY, isProduction)
			},
    		crossOriginEmbedderPolicy: isProduction // strict in production, relaxed in dev/stage for Electron/desktop
		})
	);

	// After CORS and helmet, so a browser can read the refusal: a `__proto__` key of a query string or a form, which
	// the parsers drop without a word, is refused with a 400 naming it (see ./reserved-data-keys.middleware.ts).
	app.use(refuseReservedDataKeys());

	// Compress responses (gzip / Brotli, negotiated per request). Nothing did until now — the API's JSON bodies
	// crossed the network as they were (`/role-permissions/me` ~164 KB). See ./response-compression.ts.
	const compressionSettings = resolveResponseCompression(process.env);
	const responseCompression = createResponseCompression(compressionSettings);
	if (responseCompression) {
		app.use(responseCompression);
		console.log(
			chalk.green(
				`Response compression on (level ${compressionSettings.level}, from ${compressionSettings.threshold} bytes)`
			)
		);
	} else {
		console.log(chalk.yellow('Response compression off (API_COMPRESSION)'));
	}

	// Set the global prefix for routes
	const globalPrefix = 'api';
	app.setGlobalPrefix(globalPrefix);

	// The request context on the one route that lives outside the prefix.
	//
	// `RequestContextMiddleware` is registered with `forRoutes('{*splat}')`, and Nest scopes a middleware
	// pattern to the global prefix — so it covers `/api/*` and nothing else. The GraphQL endpoint is
	// mounted at `/graphql`, outside the prefix, so an operation arriving there ran with no request
	// context at all: `RequestContext.currentTenantId()` answered null inside every resolver, and the
	// tenant guard therefore refused every guarded operation, including the kernel's own, for callers
	// whose grants were perfectly correct. Mounting the same middleware on that endpoint is what makes
	// a resolver's request scope real; the REST surface is untouched, because the pattern it already
	// had still applies.
	// The configured path, where Apollo serves the endpoint — not the default, which a deployment may have changed.
	const graphqlPath = graphqlEndpointPath(config.apiConfigOptions?.graphqlConfigOptions?.path);
	try {
		// Resolved per request, not once here. Nest instantiates the middleware while the application
		// is initialised — after this code runs — so an instance read now does not exist yet, and one
		// looked up from the container instead does not return at all. By the time a request arrives
		// the instance is there; until it is, the request is passed through rather than failed, because
		// a missing request scope is a degraded operation and not a reason to refuse one.
		let warned = false;
		app.getHttpAdapter()
			.getInstance()
			.use(graphqlPath, (request, response, next) => {
				const requestContextMiddleware = RequestContextMiddleware.instance;
				if (!requestContextMiddleware) {
					if (!warned) {
						warned = true;
						console.warn(
							`Request context middleware is not available; an operation on ${graphqlPath} runs without a request scope.`
						);
					}
					return next();
				}
				return requestContextMiddleware.use(request, response, next);
			});
		console.log(`Request context middleware mounted on ${graphqlPath}`);
	} catch (error) {
		// Reported rather than thrown: a deployment whose GraphQL operations cannot be scoped is worse
		// off than one that boots without them, but a boot that fails here would take the REST surface
		// down with it — and REST is the surface that already works.
		console.warn(`Could not mount the request context middleware on ${graphqlPath}: ${error}`);
	}

	// MikroORM's request context on the same endpoint, for the same reason. `@mikro-orm/nestjs` registers its
	// own middleware for every route, and Nest scopes that pattern to the prefix too, so an operation on
	// `/graphql` ran on MikroORM's global EntityManager, which refuses context-specific work: under
	// `DB_ORM=mikro-orm` the JWT strategy's user lookup failed with "Using global EntityManager instance
	// methods for context specific actions is disallowed", and every authenticated GraphQL operation was
	// answered AUTH_REQUIRED while the same token worked over REST. Each operation now gets its own fork, as
	// each REST request does. Under TypeORM nothing is mounted.
	if (getORMType() === MultiORMEnum.MikroORM) {
		try {
			let orm: MikroORM | undefined;
			app.getHttpAdapter()
				.getInstance()
				.use(graphqlPath, (request, response, next) => {
					try {
						// Resolved on the first request, like the middleware above: the container is not ready here.
						orm ??= app.get(MikroORM, { strict: false });
					} catch {
						return next();
					}
					return RequestContext.create(orm.em, next);
				});
			console.log(`MikroORM request context mounted on ${graphqlPath}`);
		} catch (error) {
			console.warn(`Could not mount the MikroORM request context on ${graphqlPath}: ${error}`);
		}
	}

	// Never let database internals reach a client. Many services re-throw a caught ORM error as
	// `new BadRequestException(error)`, and Nest serializes that object's enumerable properties —
	// which on a TypeORM QueryFailedError are exactly `query`, `parameters` and `driverError`. This
	// filter replaces such a payload with a safe message and leaves every other response untouched.
	// The adapter MUST be passed: BaseExceptionFilter resolves it through @Optional() @Inject(),
	// which only runs under DI. Constructed with `new`, it would have none, and super.catch() would
	// throw while handling every ordinary HttpException.
	//
	// Both filters hand each server error to the sink a plugin bound to ERROR_OCCURRENCE_SINK once its reply is
	// written; with none bound they hand nothing over.
	const errorOccurrences = new ErrorOccurrenceReporter(resolveErrorOccurrenceSink(app));
	app.useGlobalFilters(new DatabaseErrorFilter(app.getHttpAdapter(), errorOccurrences));

	// The error envelope. It is registered SECOND on purpose, and that order is load-bearing:
	// Nest reverses the global filter list before it selects the first match
	// (`RouterExceptionFilters.create` → `setCustomFilters(filters.reverse())`, then
	// `selectExceptionFilterMetadata` → `Array.find`), so the LAST filter registered globally is
	// the FIRST one consulted. Both filters are declared `@Catch(HttpException)`; registered the
	// other way round, the database filter would answer first and no response would ever carry a
	// code.
	//
	// The database filter's line above is NOT removed and must not be: it is the net that keeps
	// database internals out of responses if this filter is ever reverted, and the envelope filter
	// delegates to that same filter's own `catch` for every exception it does not own.
	app.useGlobalFilters(new ApiExceptionFilter(app.getHttpAdapter(), errorOccurrences));

	// Get the AppService
	const appService = app.select(AppModule).get(AppService);

	// Seed DB if empty, using ORM-specific behavior
	await seedDatabaseIfEmpty(app, appService);

	/**
	 * Dependency injection with class-validator.
	 *
	 * class-validator asks this container for every constraint of every validated property. Handing it Nest's
	 * context directly made Nest throw (and class-validator catch) an `UnknownElementException` for every
	 * built-in constraint on every request; the cached container asks Nest once per class and otherwise
	 * behaves as class-validator's own default container does (see CachedValidatorContainer).
	 */
	useContainer(new CachedValidatorContainer(app.select(ValidatorModule)), { fallbackOnErrors: true });

	// Start the server
	const { port = 3000, host = '0.0.0.0' } = config.apiConfigOptions;
	console.log(chalk.green(`Configured Host: ${host}`));
	console.log(chalk.green(`Configured Port: ${port}`));

	// Configure Swagger for API documentation
	const swaggerPath = await setupSwagger(app);
	console.log(chalk.green(`Swagger documentation available at http://${host}:${port}/${swaggerPath}`));

	// Configure Atlassian Connect Express
	// const addon = ac(express());
	// app.use(addon.middleware());

	await app.listen(port, host, () => {
		console.log(`Application is running on http://${host}:${port}`);

		// Note: do not change this prefix because we may use it to detect the success message from the running server!
		const successMessagePrefix = 'Listening at http';

		const message = `${successMessagePrefix}://${host}:${port}/${globalPrefix}`;
		console.log(chalk.magenta(message));

		// Send message to parent process (desktop app)
		if (process.send) {
			process.send(message);
		}

		if (environment.demo) {
			console.log(chalk.yellow('Application is running in DEMO mode'));

			// Run demo seed after the HTTP server starts
			seedDemoIfEmpty(app, appService)
				.then(() => {
					console.log(chalk.green('Demo environment seeded successfully'));
				})
				.catch((error) => {
					console.log(chalk.red('Error seeding demo environment:'), error);
				});
		}
	});

	// Behind nginx / an ingress, idle upstream connections are reused for up to its keepalive_timeout (60 s by
	// default). Node's 5 s keepAliveTimeout let the API close a socket nginx was about to reuse — a sporadic
	// 502. The API now outlives the proxy's idle timeout (API_KEEP_ALIVE_TIMEOUT_MS, default 65 s); see
	// ./server-timeouts.ts.
	const { keepAliveTimeout, headersTimeout } = applyKeepAliveTimeouts(
		app.getHttpServer(),
		resolveKeepAliveTimeout(process.env.API_KEEP_ALIVE_TIMEOUT_MS)
	);
	console.log(chalk.green(`HTTP keepAliveTimeout ${keepAliveTimeout} ms, headersTimeout ${headersTimeout} ms`));

	console.timeEnd(chalk.yellow('✔ Total Application Bootstrap Time'));

	return app;
}

/**
 * Handles uncaught exceptions.
 * @param error - The uncaught exception.
 */
function handleUncaughtException(error: Error) {
	console.error('Uncaught Exception Handler in Bootstrap:', error);
	setTimeout(() => {
		process.exit(1);
	}, 3000);
}

/**
 * Handles unhandled rejections.
 * @param reason - The reason for the unhandled rejection.
 * @param promise - The rejected promise.
 */
function handleUnhandledRejection(reason: any, promise: Promise<any>) {
	console.error('Unhandled Rejection at:', promise, 'reason:', reason);
}

/** The only Cross-Origin-Resource-Policy values helmet accepts. */
const CORP_POLICIES = ['same-origin', 'same-site', 'cross-origin'] as const;

export type CorpPolicy = (typeof CORP_POLICIES)[number];

/**
 * Resolves the Cross-Origin-Resource-Policy from the environment, falling back to the per-environment
 * default. The value is VALIDATED rather than asserted: helmet throws while initializing on an
 * unknown policy, so a typo in `CORP_POLICY` would stop the API from starting at all.
 *
 * @param value - The raw `CORP_POLICY` environment value.
 * @param isProduction - Whether the API runs in production.
 * @returns A policy helmet accepts.
 */
export function resolveCorpPolicy(value: string | undefined, isProduction: boolean): CorpPolicy {
	const fallback: CorpPolicy = isProduction ? 'same-site' : 'cross-origin';
	const normalized = value?.trim().toLowerCase();

	if (!normalized) {
		return fallback;
	}
	if ((CORP_POLICIES as readonly string[]).includes(normalized)) {
		return normalized as CorpPolicy;
	}

	console.warn(
		`⚠️ Ignoring invalid CORP_POLICY "${value}" — expected one of ${CORP_POLICIES.join(', ')}. Using "${fallback}".`
	);
	return fallback;
}

/**
 * Creates a CORS origin callback that validates request origins against a list of allowed origins.
 *
 * @param allowedOrigins - Array of allowed origin strings.
 * @returns A CORS origin callback function.
 */
function createCorsOriginCallback(allowedOrigins: string[]) {
	return (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
		// Allow requests with no origin (e.g. server-to-server, curl, mobile apps)
		if (!origin || allowedOrigins.includes(origin)) {
			callback(null, true);
		} else {
			// Suppress CORS headers without triggering Express error handler (avoids 500).
			// The browser will block the request with a standard CORS error on the client side.
			console.warn(`[CORS] Blocked request from origin: ${origin}`);
			callback(null, false);
		}
	};
}

/**
 * Registers a plugin configuration, applying pre-bootstrap operations to ensure it's ready for use.
 *
 * @param config - The partial application configuration to be pre-bootstrapped.
 * @returns A promise that resolves to the pre-bootstrapped application configuration.
 */
export async function registerPluginConfig(config: Partial<ApplicationPluginConfig>): Promise<ApplicationPluginConfig> {
	// Apply pre-bootstrap operations and return the updated configuration
	return await preBootstrapApplicationConfig(config);
}

/**
 * Run demo seed after the HTTP server starts.
 * When MikroORM is selected, wrap in a RequestContext so repositories use a scoped EntityManager.
 */
async function seedDemoIfEmpty(app: INestApplication, appService: AppService): Promise<void> {
	console.log('Seeding demo data if database is empty...', environment.demo);

	// Get the ORM type
	const ormType = getORMType();

	// Seed DB if empty based on the ORM type
	if (ormType === MultiORMEnum.MikroORM) {
		// Get the MikroORM instance
		const mikroOrm = app.get(MikroORM);

		// Seed DB if empty inside a MikroORM RequestContext
		await RequestContext.create(mikroOrm.em, async () => {
			await appService.seedDemoIfEmpty();
		});
	} else {
		// Seed DB if empty for TypeORM
		await appService.seedDemoIfEmpty();
	}
}

/**
 * Seed DB if empty.
 * - When MikroORM is selected (DB_ORM=mikro-orm), run seeding inside a RequestContext
 *   so repositories use a scoped EntityManager instead of the global instance.
 * - Otherwise (TypeORM), keep the existing behavior.
 */
async function seedDatabaseIfEmpty(app: INestApplication, appService: AppService): Promise<void> {
	console.log('Seeding database if empty...', environment.demo);

	// Get the ORM type
	const ormType = getORMType();

	// Seed DB if empty based on the ORM type
	if (ormType === MultiORMEnum.MikroORM) {
		// Get the MikroORM instance
		const mikroOrm = app.get(MikroORM);

		// Seed DB if empty inside a MikroORM RequestContext
		await RequestContext.create(mikroOrm.em, async () => {
			await appService.seedDBIfEmpty();
		});
	} else {
		// Seed DB if empty for TypeORM
		await appService.seedDBIfEmpty();
	}
}

/**
 * Prepares the application configuration before initializing plugins.
 * Configures migration settings, registers entities and subscribers,
 * and applies additional plugin configurations.
 *
 * @param applicationConfig - The initial application configuration.
 * @returns A promise that resolves to the final application configuration after pre-bootstrap operations.
 */
export async function preBootstrapApplicationConfig(applicationConfig: Partial<ApplicationPluginConfig>) {
	console.time(chalk.yellow('✔ Pre Bootstrap Application Config Time'));

	if (Object.keys(applicationConfig).length > 0) {
		// Set initial configuration if any properties are provided
		await defineConfig(applicationConfig);
	}

	// Register core and plugin entities, subscribers and migrations in parallel
	const [entities, subscribers, migrations] = await Promise.all([
		preBootstrapRegisterEntities(applicationConfig),
		preBootstrapRegisterSubscribers(applicationConfig),
		preBootstrapRegisterMigrations(applicationConfig)
	]);

	// Update configuration with migrations, registered entities and subscribers
	await defineConfig({
		dbConnectionOptions: {
			...getMigrationsConfig(),
			migrations,
			entities: entities as Array<Type<any>>, // Core and plugin entities
			subscribers: subscribers as Array<Type<EntitySubscriberInterface>> // Core and plugin subscribers
		},
		dbMikroOrmConnectionOptions: {
			entities: entities as Array<Type<any>>, // MikroORM entities
			subscribers: subscribers as Array<EventSubscriber> // MikroORM subscribers
		}
	});

	// Apply additional plugin configurations
	const config = await preBootstrapPluginConfigurations(getConfig());

	// Log the current database configuration (for debugging or informational purposes)
	logDBConfig(config);

	// Opt-in (DB_CREATE_IF_NOT_EXISTS=true, off by default): create the configured PostgreSQL / MySQL database when
	// the server does not have it yet. Runs here, with the final connection options and before anything connects,
	// so the API, `yarn seed*`, the migration commands and the worker all get it (see ../database/provision).
	await ensureDatabaseExists(config.dbConnectionOptions);

	// Register custom entity fields for Type ORM
	await registerTypeOrmCustomFields(config);

	console.timeEnd(chalk.yellow('✔ Pre Bootstrap Application Config Time'));

	// Return the final configuration after all pre-bootstrap operations
	return config;
}

/**
 * Asynchronously applies configurations from plugin configuration functions
 * to the given application configuration, in parallel.
 *
 * @param config - The initial application configuration to be modified.
 * @returns A promise that resolves to the updated application configuration.
 */
async function preBootstrapPluginConfigurations(config: ApplicationPluginConfig): Promise<ApplicationPluginConfig> {
	console.time(chalk.yellow('✔ Pre Bootstrap Plugin Configurations Time'));

	// Retrieve a list of plugin configuration functions based on the provided config
	const pluginConfigurations = getPluginConfigurations(config.plugins);

	// Iterate over each plugin configuration function
	for await (const pluginConfigurationFn of pluginConfigurations) {
		// Check if the item is a function, and apply it to the current configuration
		if (typeof pluginConfigurationFn === 'function') {
			// Update the config by applying the function and awaiting its result
			config = await pluginConfigurationFn(config);
		}
	}

	console.timeEnd(chalk.yellow('✔ Pre Bootstrap Plugin Configurations Time'));

	// Return the modified configuration
	return config;
}

/**
 * Registers the database migrations of the application.
 *
 * The platform's own migrations are discovered from a directory glob; a plugin instead ships the
 * migration classes for the tables it owns and declares them on its metadata. Both are merged into
 * one list here, before the connection is created, so that a plugin's schema travels with the
 * plugin rather than being added to the platform's shared migration folder.
 *
 * Ordering is decided by each migration's own timestamp, never by the order plugins are listed in,
 * and an installation whose declared migrations cannot be ordered is refused at boot rather than
 * applied in file-system order.
 *
 * @param config - The application configuration that may contain plugin migrations.
 * @returns A promise that resolves to the merged list of migration paths and classes.
 * @throws Error when a plugin migration carries no timestamp or two migrations share one.
 */
export async function preBootstrapRegisterMigrations(
	config: Partial<ApplicationPluginConfig>
): Promise<Array<Function | string>> {
	try {
		console.time(chalk.yellow('✔ Pre Bootstrap Register Migrations Time'));

		// The platform's own migrations remain a directory glob.
		const { migrations: platformMigrationPaths } = getMigrationsConfig();

		// Collect every migration declared by a plugin, remembering which plugin declared it so a
		// conflicting timestamp can be reported against a package rather than against a class name.
		const ownerByMigration = new Map<Type<any>, string>();
		for (const plugin of config.plugins ?? []) {
			const identity = isDynamicModule(plugin) ? plugin.module : plugin;
			for (const migration of getMigrationsFromPlugins([plugin])) {
				if (!ownerByMigration.has(migration)) {
					ownerByMigration.set(migration, identity?.name ?? 'unnamed plugin');
				}
			}
		}

		const declaredMigrations = getMigrationsFromPlugins(config.plugins);
		const orderedMigrations = orderPluginMigrations(
			declaredMigrations,
			(migration) => ownerByMigration.get(migration) ?? 'unknown plugin'
		);

		if (orderedMigrations.length > 0) {
			console.log(
				chalk.green(
					`Plugin migrations registered: ${orderedMigrations.length} ` +
						`(oldest ${orderedMigrations[0].timestamp}, newest ${
							orderedMigrations[orderedMigrations.length - 1].timestamp
						})`
				)
			);
		}

		const registeredMigrations: Array<Function | string> = [
			...(platformMigrationPaths as Array<string>),
			...orderedMigrations.map((entry) => entry.migration as Function)
		];

		console.timeEnd(chalk.yellow('✔ Pre Bootstrap Register Migrations Time'));
		return registeredMigrations;
	} catch (error) {
		console.log(chalk.red('Error registering migrations:'), error);
		throw error;
	}
}

/**
 * Register entities from core and plugin configurations.
 * Ensures no conflicts between core entities and plugin entities.
 *
 * Uses a Set for O(1) conflict detection instead of Array.some() which is O(n).
 *
 * @param config - Plugin configuration containing plugin entities.
 * @returns A promise that resolves to an array of registered entity types.
 * @throws ConflictException if a plugin entity conflicts with a core entity.
 */
export async function preBootstrapRegisterEntities(
	config: Partial<ApplicationPluginConfig>
): Promise<Array<Type<any>>> {
	try {
		console.time(chalk.yellow('✔ Pre Bootstrap Register Entities Time'));

		// Retrieve core entities and plugin entities
		const coreEntitiesList = [...coreEntities] as Array<Type<any>>;
		const pluginEntitiesList = getEntitiesFromPlugins(config.plugins);

		// Build a Set of core entity names for O(1) conflict detection
		const coreEntityNames = new Set(coreEntitiesList.map((entity) => entity.name));

		// Check for conflicts - O(n) instead of O(n²) with Array.some()
		for (const pluginEntity of pluginEntitiesList) {
			if (coreEntityNames.has(pluginEntity.name)) {
				throw new ConflictException({
					message: `Entity conflict: ${pluginEntity.name} conflicts with core entities.`
				});
			}
		}

		// Merge entities - spread is more efficient than repeated push
		const registeredEntities = [...coreEntitiesList, ...pluginEntitiesList];

		console.timeEnd(chalk.yellow('✔ Pre Bootstrap Register Entities Time'));
		return registeredEntities;
	} catch (error) {
		console.log(chalk.red('Error registering entities:'), error);
		throw error;
	}
}

/**
 * Registers subscriber entities from core and plugin configurations, ensuring no conflicts.
 *
 * Uses a Set for O(1) conflict detection instead of Array.some() which is O(n).
 *
 * @param config - The application configuration that might contain plugin subscribers.
 * @returns A promise that resolves to an array of registered subscriber entity types.
 * @throws ConflictException if a plugin subscriber conflicts with a core subscriber.
 */
async function preBootstrapRegisterSubscribers(
	config: Partial<ApplicationPluginConfig>
): Promise<Array<Type<EntitySubscriberInterface>>> {
	try {
		console.time(chalk.yellow('✔ Pre Bootstrap Register Subscribers Time'));

		// List of core subscribers
		const coreSubscribersList = [...coreSubscribers] as Array<Type<EntitySubscriberInterface>>;

		// Get plugin subscribers from the application configuration
		const pluginSubscribersList = getSubscribersFromPlugins(config.plugins);

		// Build a Set of core subscriber names for O(1) conflict detection
		const coreSubscriberNames = new Set(coreSubscribersList.map((subscriber) => subscriber.name));

		// Check for conflicts - O(n) instead of O(n²) with Array.some()
		for (const pluginSubscriber of pluginSubscribersList) {
			if (coreSubscriberNames.has(pluginSubscriber.name)) {
				throw new ConflictException({
					message: `Error: ${pluginSubscriber.name} conflicts with default subscribers.`
				});
			}
		}

		// Merge subscribers - spread is more efficient than repeated push
		const registeredSubscribers = [...coreSubscribersList, ...pluginSubscribersList];

		console.timeEnd(chalk.yellow('✔ Pre Bootstrap Register Subscribers Time'));

		// Return the merged list of subscribers
		return registeredSubscribers;
	} catch (error) {
		console.log(chalk.red('Error registering subscribers:'), error);
		throw error;
	}
}

/**
 * Gets the migrations directory and CLI migration paths.
 *
 * @returns An object containing paths for migrations and CLI migrations directory.
 */
export function getMigrationsConfig() {
	// Determine if running from dist or source
	const isDist = __dirname.includes('dist');
	const isElectron = !!environment.isElectron; // check if electron

	console.log('Migration isDist: ->', isDist);
	console.log('Migration isElectron: ->', isElectron);
	console.log('Migration process.cwd(): ->', process.cwd());
	console.log('Migration __dirname: ->', __dirname);

	// Base migrations directory
	const migrationsDir = path.resolve(
		__dirname,
		isElectron
			? './../database/migrations/*.js' // Only .ts if Electron
			: './../database/migrations/*{.ts,.js}' // Otherwise .ts or .js
	);
	console.log('Migration migrationsDir: ->', migrationsDir);

	if (!fs.existsSync(path.dirname(migrationsDir))) {
		chalk.red(console.log(`Migrations directory not found: ${migrationsDir}`));
	}

	// CLI Migrations directory path
	const cliMigrationsDir = path.resolve(__dirname, './../database/migrations'); // Adjusted for src structure
	console.log('Migration cliMigrationsDir: ->', cliMigrationsDir);

	if (!fs.existsSync(path.dirname(cliMigrationsDir))) {
		chalk.red(console.log(`CLI migrations directory not found: ${cliMigrationsDir}`));
	}

	// Return the migration paths
	return {
		migrations: [migrationsDir],
		cli: {
			migrationsDir: cliMigrationsDir
		}
	};
}

/**
 * Connection-option keys that must never be written to stdout. Compared case-insensitively, so
 * `sslCA`, `sslca` and `SSLCA` are all covered — driver options differ in casing between drivers.
 */
const DB_CONFIG_SECRET_KEYS = new Set(
	['password', 'passphrase', 'ssl', 'sslkey', 'sslcert', 'sslca', 'key', 'cert', 'ca', 'pfx', 'secret', 'token'].map(
		(key) => key.toLowerCase()
	)
);

const REDACTED = '[REDACTED]';
const CIRCULAR = '[CIRCULAR]';

/**
 * Returns a copy of `value` with every credential-bearing field replaced by a placeholder.
 * Recurses into plain objects and arrays so nested config (`extra`, `replication`, …) is covered too.
 *
 * Fails closed by design: anything past the depth limit is replaced wholesale rather than passed
 * through unchecked, and repeated object references are collapsed so that a cyclic config cannot
 * make the `JSON.stringify` in `logDBConfig` throw and abort startup.
 */
function redactDBSecrets(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
	// 6 levels is far deeper than any real DB config; redact rather than emit unchecked data.
	if (depth > 6) return REDACTED;
	if (value === null || typeof value !== 'object') return value;

	// Break reference cycles - without this, JSON.stringify() would throw on a cyclic config.
	if (seen.has(value as object)) return CIRCULAR;
	seen.add(value as object);

	try {
		if (Array.isArray(value)) return value.map((item) => redactDBSecrets(item, depth + 1, seen));

		return Object.fromEntries(
			Object.entries(value as Record<string, unknown>).map(([key, val]) => {
				if (val === undefined || val === null) return [key, val];
				if (DB_CONFIG_SECRET_KEYS.has(key.toLowerCase())) return [key, REDACTED];
				// A connection URL can embed `user:password@host` in its userinfo section. Keep the
				// username - it is a useful diagnostic - and redact only the password.
				if ((key === 'url' || key === 'connectionString') && typeof val === 'string') {
					return [
						key,
						val.replace(/\/\/([^:@/]*)(:[^@/]*)?@/, (match, user, password) =>
							password ? `//${user}:${REDACTED}@` : match
						)
					];
				}
				return [key, redactDBSecrets(val, depth + 1, seen)];
			})
		);
	} finally {
		// Only a true ancestor cycle should collapse; a value referenced twice in sibling
		// branches is not a cycle and should still be rendered in full.
		seen.delete(value as object);
	}
}

/**
 * Logs the current database configuration for debugging or informational purposes.
 * Excludes entities and subscribers arrays to keep the output readable.
 *
 * ⚠️ This writes to stdout, which on Kubernetes is readable by anyone who can run
 * `kubectl logs` on the namespace, and is shipped to whatever log backend is configured.
 * Every credential-bearing field is therefore redacted before it is serialised —
 * do not reintroduce a raw `JSON.stringify` of the connection options here.
 */
function logDBConfig(config: ApplicationPluginConfig): void {
	// Destructure to exclude entities and subscribers from the log output
	const { entities, subscribers, ...dbConfigWithoutEntities } = config.dbConnectionOptions;
	console.log(chalk.green(`DB Config: ${JSON.stringify(redactDBSecrets(dbConfigWithoutEntities))}`));
}
