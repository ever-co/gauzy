/**
 * Stable machine error codes for the Documents plugin.
 *
 * Every thrown `HttpException` carries `{ statusCode, message, code }` where `code` is one of
 * these constants — the frontend maps codes to i18n keys.
 */
export const DOCS_FILE_VIA_UPLOAD = 'DOCS_FILE_VIA_UPLOAD';
export const DOCS_PARENT_NOT_CONTAINER = 'DOCS_PARENT_NOT_CONTAINER';
export const DOCS_CONTENT_JSON_REQUIRED = 'DOCS_CONTENT_JSON_REQUIRED';
export const DOCS_CONTENT_CONFLICT = 'DOCS_CONTENT_CONFLICT';
export const DOCS_LOCKED = 'DOCS_LOCKED';
export const DOCS_EXTRACTED_TEXT_EDITED = 'DOCS_EXTRACTED_TEXT_EDITED';
export const DOCS_TREE_CYCLE = 'DOCS_TREE_CYCLE';
export const DOCS_REORDER_MIXED_PARENTS = 'DOCS_REORDER_MIXED_PARENTS';
export const DOCS_DELETE_REQUIRES_ARCHIVE = 'DOCS_DELETE_REQUIRES_ARCHIVE';
export const DOCS_NOT_A_FILE = 'DOCS_NOT_A_FILE';
export const DOCS_NOT_A_PAGE = 'DOCS_NOT_A_PAGE';
export const DOCS_NOT_READY = 'DOCS_NOT_READY';
export const DOCS_REVIEW_NOT_PENDING = 'DOCS_REVIEW_NOT_PENDING';
export const DOCS_QUERY_TOO_SHORT = 'DOCS_QUERY_TOO_SHORT';
export const DOCS_SOURCE_RESERVED = 'DOCS_SOURCE_RESERVED';
export const DOCS_FILE_TOO_LARGE = 'DOCS_FILE_TOO_LARGE';
export const DOCS_FILE_TYPE_REJECTED = 'DOCS_FILE_TYPE_REJECTED';
export const DOCS_CATEGORY_EXISTS = 'DOCS_CATEGORY_EXISTS';
export const DOCS_CATEGORY_SYSTEM = 'DOCS_CATEGORY_SYSTEM';
export const DOCS_SHARE_TARGET = 'DOCS_SHARE_TARGET';
export const DOCS_SHARE_NOT_PRIVATE = 'DOCS_SHARE_NOT_PRIVATE';
export const DOCS_BULK_ACTION_UNSUPPORTED = 'DOCS_BULK_ACTION_UNSUPPORTED';
export const DOCS_NOT_INDEXABLE = 'DOCS_NOT_INDEXABLE';
/** A share row for the same (document, employee|team) target already exists. */
export const DOCS_SHARE_EXISTS = 'DOCS_SHARE_EXISTS';
/** The caller is neither the document's creator nor a `DOCS_MANAGE` holder. */
export const DOCS_SHARE_FORBIDDEN = 'DOCS_SHARE_FORBIDDEN';
/** The caller may read the document but holds no write right on it (§3.4 ownership / `EDIT` share). */
export const DOCS_WRITE_FORBIDDEN = 'DOCS_WRITE_FORBIDDEN';
/** No organization scope could be resolved for the request (neither payload nor request context). */
export const DOCS_ORGANIZATION_REQUIRED = 'DOCS_ORGANIZATION_REQUIRED';
/** A `subtree` delete was requested while some descendants are still live (not archived). */
export const DOCS_SUBTREE_NOT_ARCHIVED = 'DOCS_SUBTREE_NOT_ARCHIVED';
/** A bulk `MOVE` was requested without an explicit `parentId` (`null` = root is an opt-in). */
export const DOCS_BULK_MOVE_PARENT_REQUIRED = 'DOCS_BULK_MOVE_PARENT_REQUIRED';
/** The organization storage quota would be exceeded by this upload. */
export const DOCS_QUOTA_EXCEEDED = 'DOCS_QUOTA_EXCEEDED';
/** Only the installation's operator sets an organization's storage quota (owner decision 14, 2026-10-22). */
export const DOCS_QUOTA_OPERATOR_ONLY = 'DOCS_QUOTA_OPERATOR_ONLY';
/** The inbound-email webhook is not enabled in this deployment. */
export const DOCS_INBOUND_DISABLED = 'DOCS_INBOUND_DISABLED';
/** The inbound-email webhook signature did not verify. */
export const DOCS_INBOUND_SIGNATURE_INVALID = 'DOCS_INBOUND_SIGNATURE_INVALID';
/** No armed capture address matches the recipient (unknown, inactive, or domain unverified). */
export const DOCS_INBOUND_UNKNOWN_RECIPIENT = 'DOCS_INBOUND_UNKNOWN_RECIPIENT';
/** The inbound message exceeded the configured per-message size cap. */
export const DOCS_INBOUND_TOO_LARGE = 'DOCS_INBOUND_TOO_LARGE';
/** The sender is not on the address's allowlist (spec 07 §17.2). */
export const DOCS_INBOUND_SENDER_NOT_ALLOWED = 'DOCS_INBOUND_SENDER_NOT_ALLOWED';
/** The inbound message carried no importable attachment. */
export const DOCS_INBOUND_NO_ATTACHMENTS = 'DOCS_INBOUND_NO_ATTACHMENTS';
/** The submitted `contentJson` is not a schema-valid TipTap document (`08` §6.1). */
export const DOCS_CONTENT_SCHEMA_INVALID = 'DOCS_CONTENT_SCHEMA_INVALID';
/** 404: the comment named is not a comment of this page (`…/comments/:commentId/anchor`). */
export const DOCS_COMMENT_NOT_FOUND = 'DOCS_COMMENT_NOT_FOUND';
/** 400: a comment anchor that cannot be stored (block id, offsets, quote, context or relative positions). */
export const DOCS_COMMENT_ANCHOR_INVALID = 'DOCS_COMMENT_ANCHOR_INVALID';
/** 400: a reply is on its thread's place and has no anchor of its own. */
export const DOCS_COMMENT_ANCHOR_REPLY = 'DOCS_COMMENT_ANCHOR_REPLY';
/** 403: only the author of a comment sets or removes its anchor. */
export const DOCS_COMMENT_ANCHOR_FORBIDDEN = 'DOCS_COMMENT_ANCHOR_FORBIDDEN';
/** 404: the collaboration feature (team spaces, follows, Markdown routes) is off on this installation. */
export const DOCS_COLLAB_DISABLED = 'DOCS_COLLAB_DISABLED';
/** 400: a TEAM document names no team. */
export const DOCS_TEAM_REQUIRED = 'DOCS_TEAM_REQUIRED';
/** 400: the team named is not one of the document's organization. */
export const DOCS_TEAM_NOT_IN_ORGANIZATION = 'DOCS_TEAM_NOT_IN_ORGANIZATION';
/** 403: only a member of the team (or `DOCS_MANAGE`) puts a document in its space. */
export const DOCS_TEAM_NOT_MEMBER = 'DOCS_TEAM_NOT_MEMBER';
/**
 * 409: a Markdown update cannot tell which of identical blocks a comment is anchored to (an identical block was added,
 * removed or moved), so it would move or drop the comment by a guess; nothing is written. Carries `currentRevision`
 * and the `blockIds` concerned.
 */
export const DOCS_MARKDOWN_AMBIGUOUS = 'DOCS_MARKDOWN_AMBIGUOUS';
/** The same person is not told twice of the same thing on one page within this window. */
export const DOCS_NOTIFICATION_DEDUPE_MINUTES = 10;
/** 404: importing exported workspaces is off on this installation (`GAUZY_DOCS_IMPORT_ENABLED`). */
export const DOCS_IMPORT_DISABLED = 'DOCS_IMPORT_DISABLED';
/** 400: an import request carries no zip file (multipart field `file`). */
export const DOCS_IMPORT_FILE_REQUIRED = 'DOCS_IMPORT_FILE_REQUIRED';
/** 413: the zip, or what it unpacks to, is over the import's limits. */
export const DOCS_IMPORT_TOO_LARGE = 'DOCS_IMPORT_TOO_LARGE';
/** 400: the uploaded file is not a zip archive. */
export const DOCS_IMPORT_NOT_A_ZIP = 'DOCS_IMPORT_NOT_A_ZIP';
/** 413: the zip holds more entries than the import accepts. */
export const DOCS_IMPORT_TOO_MANY_ENTRIES = 'DOCS_IMPORT_TOO_MANY_ENTRIES';
/** 400: an entry of the zip names a path outside the archive (absolute, drive letter, NUL, `..`). */
export const DOCS_IMPORT_UNSAFE_PATH = 'DOCS_IMPORT_UNSAFE_PATH';
/** 400: the zip holds a symbolic link. */
export const DOCS_IMPORT_SYMLINK = 'DOCS_IMPORT_SYMLINK';
/** 413: an entry inflates far past its compressed size, or past the size it declares (a zip bomb). */
export const DOCS_IMPORT_ZIP_BOMB = 'DOCS_IMPORT_ZIP_BOMB';
/** 400: the zip holds no page file — it is not an exported workspace. */
export const DOCS_IMPORT_NO_PAGES = 'DOCS_IMPORT_NO_PAGES';
/** 404: PDF export is off on this installation (`GAUZY_DOCS_PDF_EXPORT_ENABLED`). */
export const DOCS_PDF_EXPORT_DISABLED = 'DOCS_PDF_EXPORT_DISABLED';
/** 413: a subtree's Markdown zip would hold more pages and files than the export takes (it is refused, never cut). */
export const DOCS_MARKDOWN_TOO_MANY_PAGES = 'DOCS_MARKDOWN_TOO_MANY_PAGES';
/** 413: a subtree PDF would hold more pages than `GAUZY_DOCS_PDF_MAX_PAGES`. */
export const DOCS_PDF_TOO_MANY_PAGES = 'DOCS_PDF_TOO_MANY_PAGES';
/** The submitted `contentBinary` exceeds `GAUZY_DOCS_MAX_BINARY_BYTES` (`10` §7.1 P6). */
export const DOCS_CONTENT_BINARY_TOO_LARGE = 'DOCS_CONTENT_BINARY_TOO_LARGE';

/**
 * Environment variable keys read by `docs.config.ts`.
 */
export const ENV_GAUZY_DOCS_MAX_FILE_SIZE = 'GAUZY_DOCS_MAX_FILE_SIZE';
/** `true` switches the collaboration feature on: team spaces, follow / mute, Markdown export and update. Off by default. */
export const ENV_GAUZY_DOCS_COLLAB_ENABLED = 'GAUZY_DOCS_COLLAB_ENABLED';
export const ENV_GAUZY_DOCS_MAX_BINARY_BYTES = 'GAUZY_DOCS_MAX_BINARY_BYTES';
export const ENV_GAUZY_DOCS_AI_ENABLED = 'GAUZY_DOCS_AI_ENABLED';
export const ENV_GAUZY_DOCS_EMBEDDING_MODEL = 'GAUZY_DOCS_EMBEDDING_MODEL';
export const ENV_GAUZY_DOCS_CLASSIFY_MODEL = 'GAUZY_DOCS_CLASSIFY_MODEL';
export const ENV_GAUZY_DOCS_VERSION_DEBOUNCE_MINUTES = 'GAUZY_DOCS_VERSION_DEBOUNCE_MINUTES';
export const ENV_GAUZY_DOCS_QUEUE_CONCURRENCY = 'GAUZY_DOCS_QUEUE_CONCURRENCY';
/**
 * Master switch for BullMQ-backed pipeline dispatch. Defaults to whatever
 * `isSchedulerQueueRootEnabled()` says — i.e. ON exactly where a `SchedulerModule.forRoot()`
 * BullMQ root is registered (`REDIS_ENABLED=true` and `SCHEDULER_QUEUE_ENABLED` not `false`).
 * Set it explicitly to force either direction; an explicit value always wins.
 *
 * 🛑 Only turn this on by hand in a process that registers a `BullModule.forRoot()` connection —
 * Redis being reachable is not enough. Without a root, `@nestjs/bullmq` throws
 * `Worker requires a connection` while building the `@Processor` and the whole API fails to
 * boot. When off, the pipeline runs inline (see `DocsQueueService`).
 */
export const ENV_GAUZY_DOCS_QUEUE_ENABLED = 'GAUZY_DOCS_QUEUE_ENABLED';

/**
 * Consumer half of the queue gate: whether THIS process runs the `DocsProcessingWorker`
 * `@Processor` in addition to enqueueing. Defaults to true wherever
 * `GAUZY_DOCS_QUEUE_ENABLED` resolves on, so a single-process deployment still drains its own
 * queue. Set to `false` on the API when a dedicated `apps/worker` is deployed — that makes the
 * API a pure producer and moves extraction/OCR/embedding off the request-serving pods.
 */
export const ENV_GAUZY_DOCS_QUEUE_WORKER_ENABLED = 'GAUZY_DOCS_QUEUE_WORKER_ENABLED';
export const ENV_GAUZY_DOCS_MAX_EXTRACTED_CHARS = 'GAUZY_DOCS_MAX_EXTRACTED_CHARS';
export const ENV_GAUZY_DOCS_STUCK_THRESHOLD_MINUTES = 'GAUZY_DOCS_STUCK_THRESHOLD_MINUTES';
export const ENV_GAUZY_DOCS_EMBEDDING_DIMS = 'GAUZY_DOCS_EMBEDDING_DIMS';
export const ENV_GAUZY_DOCS_CHUNK_TOKENS = 'GAUZY_DOCS_CHUNK_TOKENS';
export const ENV_GAUZY_DOCS_CHUNK_OVERLAP_TOKENS = 'GAUZY_DOCS_CHUNK_OVERLAP_TOKENS';
export const ENV_GAUZY_DOCS_CLASSIFY_SAMPLE_CHARS = 'GAUZY_DOCS_CLASSIFY_SAMPLE_CHARS';
export const ENV_GAUZY_DOCS_EMBED_BATCH_SIZE = 'GAUZY_DOCS_EMBED_BATCH_SIZE';
export const ENV_GAUZY_DOCS_RETRIEVAL_TOPK_MAX = 'GAUZY_DOCS_RETRIEVAL_TOPK_MAX';
export const ENV_GAUZY_DOCS_AUTO_REINDEX_ON_MODEL_CHANGE = 'GAUZY_DOCS_AUTO_REINDEX_ON_MODEL_CHANGE';
export const ENV_GAUZY_DOCS_VECTOR_STORE = 'GAUZY_DOCS_VECTOR_STORE';
export const ENV_GAUZY_DOCS_ORG_QUOTA_BYTES = 'GAUZY_DOCS_ORG_QUOTA_BYTES';
export const ENV_GAUZY_DOCS_RETRIEVAL_LOG_ENABLED = 'GAUZY_DOCS_RETRIEVAL_LOG_ENABLED';
/**
 * Master switch for provider-vision OCR (scanned PDFs + images). On by default, but OCR is a
 * per-page LLM call, so it only runs when the AI pipeline is enabled and a provider has
 * credentials. When off, a PDF with no usable text layer and an image upload both fail
 * permanently exactly as they did before OCR existed.
 */
export const ENV_GAUZY_DOCS_OCR_ENABLED = 'GAUZY_DOCS_OCR_ENABLED';
/** Hard cap on OCR'd pages per document — the cost fuse of the OCR path. */
export const ENV_GAUZY_DOCS_OCR_MAX_PAGES = 'GAUZY_DOCS_OCR_MAX_PAGES';
/**
 * Per-route rate limits (`08-permissions-security.md` §9), in requests per minute. They are
 * applied as named `@Throttle` overrides on the abuse-relevant routes only — plain CRUD reads
 * stay on the platform's global defaults.
 */
export const ENV_GAUZY_DOCS_UPLOAD_RATE_LIMIT = 'GAUZY_DOCS_UPLOAD_RATE_LIMIT';
export const ENV_GAUZY_DOCS_SEARCH_RATE_LIMIT = 'GAUZY_DOCS_SEARCH_RATE_LIMIT';
export const ENV_GAUZY_DOCS_ADMIN_OPS_RATE_LIMIT = 'GAUZY_DOCS_ADMIN_OPS_RATE_LIMIT';
export const ENV_GAUZY_DOCS_INBOUND_EMAIL_ENABLED = 'GAUZY_DOCS_INBOUND_EMAIL_ENABLED';
export const ENV_GAUZY_DOCS_INBOUND_WEBHOOK_SECRET = 'GAUZY_DOCS_INBOUND_WEBHOOK_SECRET';
export const ENV_GAUZY_DOCS_INBOUND_MAX_MESSAGE_BYTES = 'GAUZY_DOCS_INBOUND_MAX_MESSAGE_BYTES';
export const ENV_GAUZY_DOCS_INBOUND_DOMAIN = 'GAUZY_DOCS_INBOUND_DOMAIN';
/** `true` switches on the import of exported workspaces (a Markdown vault or an HTML export zip). Off by default. */
export const ENV_GAUZY_DOCS_IMPORT_ENABLED = 'GAUZY_DOCS_IMPORT_ENABLED';
/** The largest zip an import accepts, in bytes. */
export const ENV_GAUZY_DOCS_IMPORT_MAX_ZIP_BYTES = 'GAUZY_DOCS_IMPORT_MAX_ZIP_BYTES';
/** The most entries one import zip may hold. */
export const ENV_GAUZY_DOCS_IMPORT_MAX_ENTRIES = 'GAUZY_DOCS_IMPORT_MAX_ENTRIES';
/** The most bytes one import zip may unpack to. */
export const ENV_GAUZY_DOCS_IMPORT_MAX_UNCOMPRESSED_BYTES = 'GAUZY_DOCS_IMPORT_MAX_UNCOMPRESSED_BYTES';
/** `true` switches on the PDF export of a page or a subtree. Off by default. */
export const ENV_GAUZY_DOCS_PDF_EXPORT_ENABLED = 'GAUZY_DOCS_PDF_EXPORT_ENABLED';
/** The most pages one subtree PDF export takes. */
export const ENV_GAUZY_DOCS_PDF_MAX_PAGES = 'GAUZY_DOCS_PDF_MAX_PAGES';
/** Exactly `true` opens the public links of the drive to people without an account. Off by default. */
export const ENV_GAUZY_DRIVE_PUBLIC_LINKS_ENABLED = 'GAUZY_DRIVE_PUBLIC_LINKS_ENABLED';
/** Exactly `true` opens the network drive (WebDAV) endpoint. Off by default. */
export const ENV_GAUZY_DRIVE_WEBDAV_ENABLED = 'GAUZY_DRIVE_WEBDAV_ENABLED';
/** The largest file a resumable upload accepts, in bytes. */
export const ENV_GAUZY_DRIVE_MAX_FILE_SIZE = 'GAUZY_DRIVE_MAX_FILE_SIZE';
/** The size of each part of a resumable upload but the last, in bytes. */
export const ENV_GAUZY_DRIVE_UPLOAD_PART_BYTES = 'GAUZY_DRIVE_UPLOAD_PART_BYTES';

/**
 * Defaults for the environment variables above.
 */
export const DEFAULT_DOCS_MAX_FILE_SIZE = 52428800; // 50 MB
export const DEFAULT_DOCS_MAX_BINARY_BYTES = 10485760; // 10 MB
export const DEFAULT_DOCS_IMPORT_MAX_ZIP_BYTES = 104857600; // 100 MiB
export const DEFAULT_DOCS_IMPORT_MAX_ENTRIES = 5000;
export const DEFAULT_DOCS_IMPORT_MAX_UNCOMPRESSED_BYTES = 1073741824; // 1 GiB
export const DEFAULT_DOCS_PDF_MAX_PAGES = 200;
export const DEFAULT_DRIVE_MAX_FILE_SIZE = 5368709120; // 5 GiB
export const DEFAULT_DRIVE_UPLOAD_PART_BYTES = 8388608; // 8 MiB
export const DEFAULT_DOCS_EMBEDDING_MODEL = 'text-embedding-3-small';
export const DEFAULT_DOCS_VERSION_DEBOUNCE_MINUTES = 10;
export const DEFAULT_DOCS_QUEUE_CONCURRENCY = 2;
export const DEFAULT_DOCS_MAX_EXTRACTED_CHARS = 5000000; // 5 MB of markdown
export const DEFAULT_DOCS_STUCK_THRESHOLD_MINUTES = 30;
export const DEFAULT_DOCS_EMBEDDING_DIMS = 1536;
export const DEFAULT_DOCS_CHUNK_TOKENS = 512;
export const DEFAULT_DOCS_CHUNK_OVERLAP_TOKENS = 64;
export const DEFAULT_DOCS_CLASSIFY_SAMPLE_CHARS = 4000;
/** Default AND hard max — the embed stage clamps any configured value to 64. */
export const DEFAULT_DOCS_EMBED_BATCH_SIZE = 64;
export const DEFAULT_DOCS_RETRIEVAL_TOPK_MAX = 12;
export const DEFAULT_DOCS_RETRIEVAL_TOPK = 6;
/** 0 = unlimited organization storage (the documented default). */
export const DEFAULT_DOCS_ORG_QUOTA_BYTES = 0;
/** OCR page cap per document (07 §4 row 2) — pages beyond it are dropped with a visible note. */
export const DEFAULT_DOCS_OCR_MAX_PAGES = 20;
/** Per-message cap for the inbound-email webhook (25 MB). */
export const DEFAULT_DOCS_INBOUND_MAX_MESSAGE_BYTES = 26214400;
/** Requests/minute on the intake path — upload costs storage + pipeline + AI spend (§9). */
export const DEFAULT_DOCS_UPLOAD_RATE_LIMIT = 20;
/** Requests/minute on knowledge search — every query fans out to a query embedding (§9). */
export const DEFAULT_DOCS_SEARCH_RATE_LIMIT = 60;
/** Requests/minute on the fan-out admin operations (bulk actions, per-document re-index) (§9). */
export const DEFAULT_DOCS_ADMIN_OPS_RATE_LIMIT = 10;

/**
 * Window the per-route rate limits are expressed over, in milliseconds.
 *
 * 🛑 A contract with `docs.constants`' `*_RATE_LIMIT` values, which the spec states in
 * **requests per minute** — changing this without restating the limits silently rescales all
 * three of them.
 */
export const DOCS_RATE_LIMIT_WINDOW_MS = 60_000;

/**
 * Minimum `q` length accepted by a content search (`searchIn=content`) on the documents
 * list — shorter queries are rejected with 400 `DOCS_QUERY_TOO_SHORT`.
 *
 * 🛑 **This number is a contract, not a tuning knob.** A 1–2 character substring makes every
 * `contentHtml`/`extractedText` row a candidate for a result set nobody can use, so the server
 * refuses it. `01-ux-spec.md` §5 states the same 3, and the client mirrors it verbatim in
 * `DOCUMENT_CONTENT_SEARCH_MIN_CHARS` / `DOCS_CONTENT_SEARCH_MIN_CHARS`
 * (`@gauzy/plugin-docs-ui`) — its search gate, its tooltip and this guard must agree, or the
 * UI invites a query the API rejects.
 */
export const DOCS_CONTENT_SEARCH_MIN_CHARS = 3;

/**
 * Maximum number of ids accepted by the bulk endpoint.
 */
export const DOCS_BULK_MAX_IDS = 200;

/**
 * Maximum number of files accepted per upload request.
 */
export const DOCS_UPLOAD_MAX_FILES = 10;

/**
 * BullMQ enqueue options for every `docs-processing` pipeline job:
 * 1 initial attempt + 2 retries with exponential backoff from a 120 s base (≈2/4-minute delays).
 */
export const DOCS_JOB_ATTEMPTS = 3;
export const DOCS_JOB_BACKOFF_DELAY_MS = 120_000;
export const DOCS_JOB_REMOVE_ON_COMPLETE = 500;
export const DOCS_JOB_REMOVE_ON_FAIL = 1000;

/**
 * How many AI-heavy stages (`docs.classify`, `docs.embed`) one tenant may hold on a worker at a
 * time (`07-ai-knowledge.md` §3.1/§15 — "serialized per tenant").
 *
 * The worker concurrency (`GAUZY_DOCS_QUEUE_CONCURRENCY`) is a *process* budget and knows nothing
 * about who queued the work: without this cap one tenant's 500-file import fills every slot and
 * every other tenant's classification waits behind it — and, worse, monopolizes the shared
 * provider rate limit. A tenant at the cap does not block the worker: its job is moved back to
 * the delayed set (never failed, never dropped) so the slot goes to somebody else.
 */
export const DOCS_TENANT_AI_CONCURRENCY = 1;

/**
 * How long a `docs.classify` / `docs.embed` job waits before it is retried when its tenant is
 * already at {@link DOCS_TENANT_AI_CONCURRENCY}.
 *
 * Short enough that a single-tenant deployment (the common case) barely notices the hand-off,
 * long enough that a 500-job import does not re-enter the worker in a hot loop.
 */
export const DOCS_TENANT_BUSY_DEFER_DELAY_MS = 5_000;

/**
 * BullMQ `priority` of pipeline jobs sourced from a bulk import (`reason: 'import'`).
 *
 * Higher number = lower priority in BullMQ, and un-prioritized jobs (`priority` unset) are served
 * first — so interactive work (an upload, a page save, an explicit re-index) overtakes a bulk
 * import that is already in the queue. Matches the value the model-drift sweep uses.
 */
export const DOCS_BULK_IMPORT_JOB_PRIORITY = 10;

/**
 * How long a resolved `FEATURE_DOCUMENTS` answer is memoized per tenant/organization, so a burst
 * of pipeline stages costs one flag lookup instead of one per stage. Short on purpose: turning
 * the feature back on should un-park the pipeline within a minute, not a deploy.
 */
export const DOCS_FEATURE_CACHE_TTL_MS = 60_000;

/**
 * How long a pipeline stage is parked when `FEATURE_DOCUMENTS` is disabled for its tenant.
 *
 * 🛑 The stage is **re-queued with this delay, never dropped**. A document that was mid-pipeline
 * when an admin turned the feature off must resume — not silently stay `UPLOADED` forever — the
 * moment it is turned back on. One delayed job per stage+document is the whole cost of waiting.
 */
export const DOCS_FEATURE_DISABLED_PARK_DELAY_MS = 900_000; // 15 minutes

/**
 * Startup-recovery / reconcile sweep timing (§7.5 of the backend spec).
 */
export const DOCS_RECOVERY_STARTUP_DELAY_MS = 15_000; // settle delay after boot
export const DOCS_RECOVERY_UPLOADED_STALE_MINUTES = 5; // UPLOADED older than this with no job → re-enqueue
export const DOCS_RECOVERY_FAILED_AFTER_HOURS = 24; // PROCESSING stuck longer than this → FAILED
export const DOCS_RECOVERY_MAX_RUNS = 5; // PROCESSING restarted this often without an end → FAILED

/**
 * Namespace prefix for the org-defaults settings persisted as `tenant_setting` rows
 * (`docs.<organizationId>.<key>`).
 */
export const DOCS_SETTING_PREFIX = 'docs';

/**
 * Org-setting keys (namespaced under `docs.<organizationId>.`) owned by the M5 features:
 * the storage-quota override and the inbound-email capture token.
 */
export const DOCS_SETTING_QUOTA_BYTES = 'quotaBytes';
export const DOCS_SETTING_INBOUND_TOKEN = 'inboundToken';

/**
 * Replay window for the generic signed inbound-email webhook adapter — a signed request
 * older than this is rejected even when its HMAC verifies.
 */
export const DOCS_INBOUND_SIGNATURE_TOLERANCE_MS = 300_000; // 5 minutes

/** Header names read by the generic signed-webhook reference adapter. */
export const DOCS_INBOUND_SIGNATURE_HEADER = 'x-gauzy-docs-signature';
export const DOCS_INBOUND_TIMESTAMP_HEADER = 'x-gauzy-docs-timestamp';

/**
 * Header carrying a per-address relay secret, as an alternative proof to the deployment-wide HMAC
 * signature. Presented rather than used as an HMAC key because only the secret's SHA-256 is stored.
 */
export const DOCS_INBOUND_ADDRESS_SECRET_HEADER = 'x-gauzy-docs-address-secret';

/**
 * Local-part prefix of a PLATFORM capture address: `docs-<token>@<platform domain>`.
 * Kept as a constant because the address parser and the minter must agree exactly.
 */
export const DOCS_INBOUND_PLATFORM_LOCAL_PREFIX = 'docs-';

/**
 * DNS label an organization publishes to prove it controls a custom inbound domain — the record
 * is `_gauzy-docs.<domain> IN TXT "gauzy-docs-verify=<token>"`. Underscore-prefixed so it cannot
 * collide with a real hostname.
 */
export const DOCS_INBOUND_DOMAIN_TXT_PREFIX = '_gauzy-docs';

/**
 * Ceiling on a domain-verification DNS lookup. A tenant-triggered lookup queries a name *they*
 * control, so it must never be able to hold a request thread open indefinitely.
 */
export const DOCS_INBOUND_DNS_TIMEOUT_MS = 5_000;

/**
 * Permitted mailbox names for a custom-domain address. Deliberately narrower than RFC 5321: no
 * quoted strings, no dots at the edges, no consecutive dots — the shapes that make address
 * comparison ambiguous, which is exactly what routing depends on here.
 */
export const DOCS_INBOUND_LOCAL_PART_PATTERN = /^[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?$/;

/**
 * Import from exported workspaces (`docs-import-export` plan §5).
 *
 * `DOCS_IMPORT_STALE_MINUTES`: a QUEUED or RUNNING import that has not moved for this long is resumed (its reader or
 * the startup sweep re-enqueues it); `DOCS_IMPORT_MAX_RUNS`: the runs an import gets before it stays FAILED;
 * `DOCS_IMPORT_REPORT_MAX_ITEMS`: the items the report keeps (the counts are always complete);
 * `DOCS_IMPORT_MAX_PAGE_BYTES`: the text one page file may hold; `DOCS_IMPORT_PROGRESS_EVERY`: progress is saved after
 * this many items; `DOCS_IMPORT_MAX_RATIO`: the inflation ratio past which an entry above
 * `DOCS_IMPORT_RATIO_MIN_BYTES` is a zip bomb; `DOCS_IMPORT_LIST_LIMIT`: the imports `GET /imports` lists.
 */
export const DOCS_IMPORT_STALE_MINUTES = 10;
export const DOCS_IMPORT_MAX_RUNS = 3;
export const DOCS_IMPORT_REPORT_MAX_ITEMS = 5000;
export const DOCS_IMPORT_MAX_PAGE_BYTES = 2 * 1024 * 1024;
export const DOCS_IMPORT_PROGRESS_EVERY = 25;
export const DOCS_IMPORT_MAX_RATIO = 200;
export const DOCS_IMPORT_RATIO_MIN_BYTES = 1024 * 1024;
export const DOCS_IMPORT_LIST_LIMIT = 10;
/** The `externalSource` prefix of every document an import creates: `docs-import:<importId>`. */
export const DOCS_IMPORT_EXTERNAL_SOURCE_PREFIX = 'docs-import:';
