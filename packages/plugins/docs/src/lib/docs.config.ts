import {
	DEFAULT_DOCS_ADMIN_OPS_RATE_LIMIT,
	DEFAULT_DOCS_CHUNK_OVERLAP_TOKENS,
	DEFAULT_DOCS_CHUNK_TOKENS,
	DEFAULT_DOCS_CLASSIFY_SAMPLE_CHARS,
	DEFAULT_DOCS_EMBED_BATCH_SIZE,
	DEFAULT_DOCS_EMBEDDING_DIMS,
	DEFAULT_DOCS_EMBEDDING_MODEL,
	DEFAULT_DOCS_IMPORT_MAX_ENTRIES,
	DEFAULT_DOCS_IMPORT_MAX_UNCOMPRESSED_BYTES,
	DEFAULT_DOCS_IMPORT_MAX_ZIP_BYTES,
	DEFAULT_DOCS_INBOUND_MAX_MESSAGE_BYTES,
	DEFAULT_DOCS_MAX_BINARY_BYTES,
	DEFAULT_DOCS_MAX_EXTRACTED_CHARS,
	DEFAULT_DOCS_MAX_FILE_SIZE,
	DEFAULT_DOCS_OCR_MAX_PAGES,
	DEFAULT_DOCS_ORG_QUOTA_BYTES,
	DEFAULT_DOCS_PDF_MAX_PAGES,
	DEFAULT_DOCS_QUEUE_CONCURRENCY,
	DEFAULT_DOCS_RETRIEVAL_TOPK_MAX,
	DEFAULT_DOCS_SEARCH_RATE_LIMIT,
	DEFAULT_DOCS_STUCK_THRESHOLD_MINUTES,
	DEFAULT_DOCS_UPLOAD_RATE_LIMIT,
	DEFAULT_DOCS_VERSION_DEBOUNCE_MINUTES,
	DEFAULT_DRIVE_MAX_FILE_SIZE,
	DEFAULT_DRIVE_UPLOAD_PART_BYTES,
	DOCS_RATE_LIMIT_WINDOW_MS,
	ENV_GAUZY_DOCS_ADMIN_OPS_RATE_LIMIT,
	ENV_GAUZY_DOCS_AI_ENABLED,
	ENV_GAUZY_DOCS_AUTO_REINDEX_ON_MODEL_CHANGE,
	ENV_GAUZY_DOCS_CHUNK_OVERLAP_TOKENS,
	ENV_GAUZY_DOCS_CHUNK_TOKENS,
	ENV_GAUZY_DOCS_CLASSIFY_MODEL,
	ENV_GAUZY_DOCS_CLASSIFY_SAMPLE_CHARS,
	ENV_GAUZY_DOCS_COLLAB_ENABLED,
	ENV_GAUZY_DOCS_EMBED_BATCH_SIZE,
	ENV_GAUZY_DOCS_EMBEDDING_DIMS,
	ENV_GAUZY_DOCS_EMBEDDING_MODEL,
	ENV_GAUZY_DOCS_IMPORT_ENABLED,
	ENV_GAUZY_DOCS_IMPORT_MAX_ENTRIES,
	ENV_GAUZY_DOCS_IMPORT_MAX_UNCOMPRESSED_BYTES,
	ENV_GAUZY_DOCS_IMPORT_MAX_ZIP_BYTES,
	ENV_GAUZY_DOCS_INBOUND_DOMAIN,
	ENV_GAUZY_DOCS_INBOUND_EMAIL_ENABLED,
	ENV_GAUZY_DOCS_INBOUND_MAX_MESSAGE_BYTES,
	ENV_GAUZY_DOCS_INBOUND_WEBHOOK_SECRET,
	ENV_GAUZY_DOCS_MAX_BINARY_BYTES,
	ENV_GAUZY_DOCS_MAX_EXTRACTED_CHARS,
	ENV_GAUZY_DOCS_MAX_FILE_SIZE,
	ENV_GAUZY_DOCS_OCR_ENABLED,
	ENV_GAUZY_DOCS_OCR_MAX_PAGES,
	ENV_GAUZY_DOCS_ORG_QUOTA_BYTES,
	ENV_GAUZY_DOCS_PDF_EXPORT_ENABLED,
	ENV_GAUZY_DOCS_PDF_MAX_PAGES,
	ENV_GAUZY_DOCS_QUEUE_CONCURRENCY,
	ENV_GAUZY_DOCS_QUEUE_ENABLED,
	ENV_GAUZY_DOCS_QUEUE_WORKER_ENABLED,
	ENV_GAUZY_DOCS_RETRIEVAL_LOG_ENABLED,
	ENV_GAUZY_DOCS_RETRIEVAL_TOPK_MAX,
	ENV_GAUZY_DOCS_SEARCH_RATE_LIMIT,
	ENV_GAUZY_DOCS_STUCK_THRESHOLD_MINUTES,
	ENV_GAUZY_DOCS_UPLOAD_RATE_LIMIT,
	ENV_GAUZY_DOCS_VECTOR_STORE,
	ENV_GAUZY_DOCS_VERSION_DEBOUNCE_MINUTES,
	ENV_GAUZY_DRIVE_MAX_FILE_SIZE,
	ENV_GAUZY_DRIVE_PUBLIC_LINKS_ENABLED,
	ENV_GAUZY_DRIVE_UPLOAD_PART_BYTES,
	ENV_GAUZY_DRIVE_WEBDAV_ENABLED
} from './docs.constants';
import { isSchedulerQueueRootEnabled } from '@gauzy/scheduler';

/**
 * Typed configuration object parsed from the `GAUZY_DOCS_*` and `GAUZY_DRIVE_*` environment variables.
 */
export interface IDocsConfig {
	/** Per-file upload size limit in bytes. */
	maxFileSize: number;
	/** Cap on the PAGE `contentBinary` CRDT column in bytes. */
	maxBinaryBytes: number;
	/** Master switch for the AI pipeline (classification, embedding, retrieval). */
	aiEnabled: boolean;
	/** The collaboration feature: team spaces, follow / mute, Markdown export and update. Off by default. */
	collabEnabled: boolean;
	/** Embedding model id used by the knowledge pipeline. */
	embeddingModel: string;
	/** Classification model id; undefined falls back to the chat default model. */
	classifyModel?: string;
	/** Server-side debounce window for PAGE version snapshots, in minutes. */
	versionDebounceMinutes: number;
	/** `docs-processing` worker concurrency per process. */
	queueConcurrency: number;
	/** Cap on the stored extracted-markdown length, in characters. */
	maxExtractedChars: number;
	/** Recovery-scan staleness threshold for PROCESSING/INDEXING rows, in minutes. */
	stuckThresholdMinutes: number;
	/** Pinned embedding dimensionality — must match the `vector(1536)` column. */
	embeddingDims: number;
	/** Target chunk window in tokens. */
	chunkTokens: number;
	/** Token overlap carried between chunks. */
	chunkOverlapTokens: number;
	/** Head/middle/tail classification sample size in characters. */
	classifySampleChars: number;
	/** Inputs per `embedMany` call (hard max 64). */
	embedBatchSize: number;
	/** Upper bound for `topK` on the knowledge-search endpoint and chat tools. */
	retrievalTopKMax: number;
	/** Auto-sweep re-index on embedding-model drift during the reconcile scan. */
	autoReindexOnModelChange: boolean;
	/** Pinned vector-store provider id; undefined = best available (pgvector → lexical). */
	vectorStore?: string;
	/**
	 * Deployment default for the per-organization storage quota, in bytes.
	 * `0` (the default) = unlimited. Overridden per org by `docs.<orgId>.quotaBytes`.
	 */
	orgQuotaBytes: number;
	/** Kill-switch for the structured retrieval/AI-usage telemetry lines (§16). */
	retrievalLogEnabled: boolean;
	/** Master switch for the inbound-email capture webhook (§17.2) — on unless explicitly false. */
	inboundEmailEnabled: boolean;
	/** Shared secret of the generic signed-webhook reference adapter (HMAC-SHA256). */
	inboundWebhookSecret?: string;
	/** Per-message size cap for the inbound-email webhook, in bytes. */
	inboundMaxMessageBytes: number;
	/** Capture-address domain (`docs-<token>@<domain>`) — informational, reported in settings. */
	inboundDomain?: string;
	/**
	 * Master switch for provider-vision OCR (scanned PDFs + image uploads). On by default, but
	 * OCR is one LLM call per page, so it is also gated by {@link aiEnabled} and a provider with
	 * credentials — OCR runs through the same provider seam as classification.
	 */
	ocrEnabled: boolean;
	/** Hard cap on the pages OCR transcribes per document — the cost fuse of the OCR path. */
	ocrMaxPages: number;
	/** Requests per minute allowed on the upload / replace-file routes (§9). */
	uploadRateLimit: number;
	/** Requests per minute allowed on the knowledge-search route (§9). */
	searchRateLimit: number;
	/** Requests per minute allowed on the bulk / re-index admin routes (§9). */
	adminOpsRateLimit: number;
	/** Import of exported workspaces (a Markdown vault or an HTML export zip). Off by default. */
	importEnabled: boolean;
	/** The largest zip an import accepts, in bytes. */
	importMaxZipBytes: number;
	/** The most entries one import zip may hold. */
	importMaxEntries: number;
	/** The most bytes one import zip may unpack to. */
	importMaxUncompressedBytes: number;
	/** PDF export of a page or a subtree. Off by default. */
	pdfExportEnabled: boolean;
	/** The most pages one subtree PDF export takes. */
	pdfMaxPages: number;
	/** Public links of the drive, for people without an account. On only when the variable is exactly `true`. */
	drivePublicLinksEnabled: boolean;
	/** The network drive (WebDAV) endpoint. On only when the variable is exactly `true`. */
	driveWebdavEnabled: boolean;
	/** The largest file a resumable upload accepts, in bytes. */
	driveMaxFileSize: number;
	/** The size of each part of a resumable upload but the last, in bytes. */
	driveUploadPartBytes: number;
}

/**
 * Parses an integer environment variable with a fallback default.
 *
 * @param key The environment variable name.
 * @param fallback The default used when the variable is absent or not a number.
 * @returns The parsed integer value.
 */
const parseIntEnv = (key: string, fallback: number): number => {
	const raw = process.env[key];
	const parsed = raw ? Number.parseInt(raw, 10) : NaN;
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

/**
 * Parses a NON-NEGATIVE integer environment variable — unlike `parseIntEnv`, an explicit
 * `0` is a meaningful value here (quota `0` = unlimited) and must survive parsing.
 *
 * @param key The environment variable name.
 * @param fallback The default used when the variable is absent or not a number.
 * @returns The parsed integer value (>= 0).
 */
const parseNonNegativeIntEnv = (key: string, fallback: number): number => {
	const raw = process.env[key];
	const parsed = raw ? Number.parseInt(raw, 10) : NaN;
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

/**
 * Parses a boolean environment variable with a fallback default.
 *
 * @param key The environment variable name.
 * @param fallback The default used when the variable is absent.
 * @returns The parsed boolean value.
 */
const parseBoolEnv = (key: string, fallback: boolean): boolean => {
	const raw = process.env[key];
	if (raw === undefined || raw === '') {
		return fallback;
	}
	return ['true', '1', 'yes'].includes(raw.toLowerCase());
};

/**
 * Reads a switch that opens a surface people reach without signing in to the app: on only for exactly `true`, so no
 * other value, mistyped or meant for something else, opens it.
 *
 * @param key The environment variable name.
 * @returns True when the variable is exactly `true`.
 */
const isExactlyTrue = (key: string): boolean => process.env[key] === 'true';

/**
 * Reads the `GAUZY_DOCS_*` and `GAUZY_DRIVE_*` environment variables into a typed config object.
 * All variables are optional; documented defaults apply.
 *
 * @returns The resolved Documents plugin configuration.
 */
export const getDocsConfig = (): IDocsConfig => ({
	maxFileSize: parseIntEnv(ENV_GAUZY_DOCS_MAX_FILE_SIZE, DEFAULT_DOCS_MAX_FILE_SIZE),
	maxBinaryBytes: parseIntEnv(ENV_GAUZY_DOCS_MAX_BINARY_BYTES, DEFAULT_DOCS_MAX_BINARY_BYTES),
	// Default ON (owner, 2026-08-09). Safe without any AI configuration: `DocsAiService.isAiAvailable()`
	// is `aiEnabled && registryList().length > 0`, so with no provider registered the pipeline simply
	// skips the classify/embed stages and extraction + search keep working. Set to `false` to keep the
	// AI stages off even where a provider IS configured.
	aiEnabled: parseBoolEnv(ENV_GAUZY_DOCS_AI_ENABLED, true),
	collabEnabled: parseBoolEnv(ENV_GAUZY_DOCS_COLLAB_ENABLED, false),
	embeddingModel: process.env[ENV_GAUZY_DOCS_EMBEDDING_MODEL] || DEFAULT_DOCS_EMBEDDING_MODEL,
	classifyModel: process.env[ENV_GAUZY_DOCS_CLASSIFY_MODEL] || undefined,
	versionDebounceMinutes: parseIntEnv(ENV_GAUZY_DOCS_VERSION_DEBOUNCE_MINUTES, DEFAULT_DOCS_VERSION_DEBOUNCE_MINUTES),
	queueConcurrency: parseIntEnv(ENV_GAUZY_DOCS_QUEUE_CONCURRENCY, DEFAULT_DOCS_QUEUE_CONCURRENCY),
	maxExtractedChars: parseIntEnv(ENV_GAUZY_DOCS_MAX_EXTRACTED_CHARS, DEFAULT_DOCS_MAX_EXTRACTED_CHARS),
	stuckThresholdMinutes: parseIntEnv(ENV_GAUZY_DOCS_STUCK_THRESHOLD_MINUTES, DEFAULT_DOCS_STUCK_THRESHOLD_MINUTES),
	embeddingDims: parseIntEnv(ENV_GAUZY_DOCS_EMBEDDING_DIMS, DEFAULT_DOCS_EMBEDDING_DIMS),
	chunkTokens: parseIntEnv(ENV_GAUZY_DOCS_CHUNK_TOKENS, DEFAULT_DOCS_CHUNK_TOKENS),
	chunkOverlapTokens: parseIntEnv(ENV_GAUZY_DOCS_CHUNK_OVERLAP_TOKENS, DEFAULT_DOCS_CHUNK_OVERLAP_TOKENS),
	classifySampleChars: parseIntEnv(ENV_GAUZY_DOCS_CLASSIFY_SAMPLE_CHARS, DEFAULT_DOCS_CLASSIFY_SAMPLE_CHARS),
	// Hard max 64 — provider batch APIs and the cost model both assume it.
	embedBatchSize: Math.min(parseIntEnv(ENV_GAUZY_DOCS_EMBED_BATCH_SIZE, DEFAULT_DOCS_EMBED_BATCH_SIZE), 64),
	retrievalTopKMax: parseIntEnv(ENV_GAUZY_DOCS_RETRIEVAL_TOPK_MAX, DEFAULT_DOCS_RETRIEVAL_TOPK_MAX),
	autoReindexOnModelChange: parseBoolEnv(ENV_GAUZY_DOCS_AUTO_REINDEX_ON_MODEL_CHANGE, false),
	vectorStore: process.env[ENV_GAUZY_DOCS_VECTOR_STORE] || undefined,
	// 0 must survive as "unlimited" — hence the non-negative parser.
	orgQuotaBytes: parseNonNegativeIntEnv(ENV_GAUZY_DOCS_ORG_QUOTA_BYTES, DEFAULT_DOCS_ORG_QUOTA_BYTES),
	retrievalLogEnabled: parseBoolEnv(ENV_GAUZY_DOCS_RETRIEVAL_LOG_ENABLED, true),
	// Default ON (owner, 2026-08-09). Safe without a secret: `GenericSignedWebhookAdapter.verifySignature()`
	// FAILS CLOSED when `inboundWebhookSecret` is unset — it logs and rejects, so the route accepts nothing
	// until a secret is configured. It also enforces a timestamp tolerance, a constant-time compare and
	// replay consumption.
	inboundEmailEnabled: parseBoolEnv(ENV_GAUZY_DOCS_INBOUND_EMAIL_ENABLED, true),
	inboundWebhookSecret: process.env[ENV_GAUZY_DOCS_INBOUND_WEBHOOK_SECRET] || undefined,
	inboundMaxMessageBytes: parseIntEnv(
		ENV_GAUZY_DOCS_INBOUND_MAX_MESSAGE_BYTES,
		DEFAULT_DOCS_INBOUND_MAX_MESSAGE_BYTES
	),
	inboundDomain: process.env[ENV_GAUZY_DOCS_INBOUND_DOMAIN] || undefined,
	// Default ON (owner, 2026-08-09). Doubly gated: `resolveVisionModel()` returns null unless BOTH
	// `aiEnabled` and `ocrEnabled` are set AND a provider has credentials, so a deployment with no AI
	// configured never transcribes anything. Capped by `ocrMaxPages`; transcribed text is marked
	// OCR-derived and routed to review, because it is a machine reading rather than an authored document.
	ocrEnabled: parseBoolEnv(ENV_GAUZY_DOCS_OCR_ENABLED, true),
	ocrMaxPages: parseIntEnv(ENV_GAUZY_DOCS_OCR_MAX_PAGES, DEFAULT_DOCS_OCR_MAX_PAGES),
	uploadRateLimit: parseIntEnv(ENV_GAUZY_DOCS_UPLOAD_RATE_LIMIT, DEFAULT_DOCS_UPLOAD_RATE_LIMIT),
	searchRateLimit: parseIntEnv(ENV_GAUZY_DOCS_SEARCH_RATE_LIMIT, DEFAULT_DOCS_SEARCH_RATE_LIMIT),
	adminOpsRateLimit: parseIntEnv(ENV_GAUZY_DOCS_ADMIN_OPS_RATE_LIMIT, DEFAULT_DOCS_ADMIN_OPS_RATE_LIMIT),
	importEnabled: parseBoolEnv(ENV_GAUZY_DOCS_IMPORT_ENABLED, false),
	importMaxZipBytes: parseIntEnv(ENV_GAUZY_DOCS_IMPORT_MAX_ZIP_BYTES, DEFAULT_DOCS_IMPORT_MAX_ZIP_BYTES),
	importMaxEntries: parseIntEnv(ENV_GAUZY_DOCS_IMPORT_MAX_ENTRIES, DEFAULT_DOCS_IMPORT_MAX_ENTRIES),
	importMaxUncompressedBytes: parseIntEnv(
		ENV_GAUZY_DOCS_IMPORT_MAX_UNCOMPRESSED_BYTES,
		DEFAULT_DOCS_IMPORT_MAX_UNCOMPRESSED_BYTES
	),
	pdfExportEnabled: parseBoolEnv(ENV_GAUZY_DOCS_PDF_EXPORT_ENABLED, false),
	pdfMaxPages: parseIntEnv(ENV_GAUZY_DOCS_PDF_MAX_PAGES, DEFAULT_DOCS_PDF_MAX_PAGES),
	drivePublicLinksEnabled: isExactlyTrue(ENV_GAUZY_DRIVE_PUBLIC_LINKS_ENABLED),
	driveWebdavEnabled: isExactlyTrue(ENV_GAUZY_DRIVE_WEBDAV_ENABLED),
	driveMaxFileSize: parseIntEnv(ENV_GAUZY_DRIVE_MAX_FILE_SIZE, DEFAULT_DRIVE_MAX_FILE_SIZE),
	driveUploadPartBytes: parseIntEnv(ENV_GAUZY_DRIVE_UPLOAD_PART_BYTES, DEFAULT_DRIVE_UPLOAD_PART_BYTES)
});

/**
 * Rate-limit bucket key for the Documents routes.
 *
 * @param req - The incoming request, after authentication has populated `req.user`.
 * @returns `docs:<tenantId>:<userId>` for an authenticated user, otherwise a bucket keyed on the
 * Express-resolved client address (one shared bucket when even that is missing).
 */
export const docsRateLimitTracker = (req: Record<string, any>): string => {
	const tenantId = req?.user?.tenantId;
	const userId = req?.user?.id;

	if (tenantId && userId) {
		return `docs:${tenantId}:${userId}`;
	}

	const ip = typeof req?.ip === 'string' && req.ip ? req.ip : 'unresolved-client';
	return `docs:unauthenticated:${ip}`;
};

/**
 * Builds the `@Throttle()` override of one abuse-relevant Documents route
 * (`08-permissions-security.md` §9).
 *
 * Two things this deliberately does NOT do:
 *
 * - It does not register a guard. The platform owns the throttler: `ThrottlerModule` +
 *   `ThrottlerBehindProxyGuard` are wired globally in `@gauzy/core`'s `AppModule` behind
 *   `THROTTLE_ENABLED`. `@Throttle()` is pure route metadata, so these overrides bind to that
 *   guard where it exists and are an inert no-op where it does not — a plugin-local guard
 *   would instead fail to construct (no `THROTTLER_OPTIONS` provider) in every deployment
 *   that has throttling switched off.
 * - It does not emit `Retry-After` by hand — `ThrottlerGuard` already sets it (plus the
 *   `X-RateLimit-*` trio) when a bucket is exhausted.
 *
 * The tracker is the per-user key the spec asks for (`tenantId:userId`) rather than the
 * platform default of a client IP, so one tenant's burst cannot exhaust another tenant's
 * budget behind a shared egress address. Both ids come from the verified token (`req.user`), never
 * from a request header: a client-chosen value in the key would let the caller pick a fresh bucket
 * per request, the defect GHSA-86mw-2crg-vmhc describes. A request without an authenticated user
 * (there is none on these guarded routes today) degrades to the address Express resolved for it.
 *
 * @param limit Requests allowed per {@link DOCS_RATE_LIMIT_WINDOW_MS} window.
 * @returns The `@Throttle()` options for the platform's `default` named throttler.
 */
export const docsRateLimit = (limit: number) => ({
	default: {
		limit,
		ttl: DOCS_RATE_LIMIT_WINDOW_MS,
		getTracker: docsRateLimitTracker
	}
});

/**
 * Whether this process should register the BullMQ side of the `docs-processing` pipeline —
 * the `docs-processing` queue and the `DocsProcessingWorker` host.
 *
 * Read at module-definition time by `DocsModule` (Nest module metadata is static), which is
 * why it is a standalone helper rather than a field of {@link IDocsConfig}.
 *
 * 🛑 The precondition is NOT "Redis is reachable" — it is "a `BullModule.forRoot()` connection
 * is registered in THIS process". Those are different questions, and conflating them takes the
 * API down: `@nestjs/bullmq`'s registrar builds a `Worker` for every `@Processor` at
 * `onModuleInit`, and with no root it throws `Worker requires a connection`, which fails the
 * whole Nest bootstrap. That is precisely what crash-looped demo and stage when the default was
 * a bare `REDIS_ENABLED === 'true'`: Redis was reachable everywhere, but NO process that loaded
 * this plugin had a root.
 *
 * That second question is now answerable, which is why the default is no longer a flat `false`.
 * `isSchedulerQueueRootEnabled()` is the ONE expression that decides whether a root is
 * registered, and every process that loads the plugin list imports it:
 *
 * - `@gauzy/core` `AppModule`               → the API (producer-only: queueing on, cron off)
 * - `@gauzy/core` `SeederModule.forPlugins()` → the `yarn seed` CLI (same producer-only shape)
 * - `apps/worker` `AppModule`               → the worker (queueing AND cron on; it consumes)
 *
 * So the distinction survives: this does not ask "is Redis on?", it asks "did the modules that
 * build this process's graph register a root?" — and it answers by evaluating the very same
 * predicate they did, rather than by trusting a second env var an operator has to keep in sync.
 * With no root anywhere (`REDIS_ENABLED` unset, or `SCHEDULER_QUEUE_ENABLED=false`) this returns
 * false and the plugin dispatches every stage inline, which stays a fully supported path — see
 * `DocsQueueService`.
 *
 * `GAUZY_DOCS_QUEUE_ENABLED` remains the explicit per-deployment override in BOTH directions and
 * still wins outright.
 *
 * ⚠️ `apps/worker` also narrows its own root with the older `WORKER_QUEUE_ENABLED`. That flag is
 * read INSIDE `isSchedulerQueueRootEnabled()` for exactly this reason — a verification boot with
 * `WORKER_QUEUE_ENABLED=false` and Redis on produced a worker with no root while this gate still
 * said "queued", and the process died on
 * `Job "docs-reconcile-schedule" targets queue "docs-processing" but queueing is disabled.`
 * Both sides now read both flags, so they cannot disagree.
 *
 * @returns True when the queue + worker host should be registered.
 */
export const isDocsQueueEnabled = (): boolean =>
	parseBoolEnv(ENV_GAUZY_DOCS_QUEUE_ENABLED, isSchedulerQueueRootEnabled());

/**
 * Whether this process should additionally run the `docs-processing` CONSUMER — the
 * `DocsProcessingWorker` `@Processor` host that actually executes the stages.
 *
 * Defaults to ON wherever {@link isDocsQueueEnabled} is on, and that default is deliberate:
 * turning it off by default would mean a deployment that enables the queue but runs no separate
 * worker enqueues jobs nothing ever picks up, and documents would sit in `UPLOADED` forever —
 * strictly worse than the inline fallback. Producing without consuming must be an explicit choice.
 *
 * Set `GAUZY_DOCS_QUEUE_WORKER_ENABLED=false` on the API deployment (and leave it unset on
 * `apps/worker`) to make the API a pure PRODUCER, which is the point of running a dedicated
 * worker: the heavy extraction, OCR and embedding work then happens only there.
 *
 * 🛑 Never true without {@link isDocsQueueEnabled} — `DocsModule` ANDs the two. A `@Processor`
 * registered without a queue/root is the `Worker requires a connection` crash.
 *
 * @returns True when the `DocsProcessingWorker` host should be registered.
 */
export const isDocsQueueWorkerEnabled = (): boolean =>
	isDocsQueueEnabled() && parseBoolEnv(ENV_GAUZY_DOCS_QUEUE_WORKER_ENABLED, true);
