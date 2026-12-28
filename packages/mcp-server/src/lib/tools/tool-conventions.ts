import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { authManager } from '../common/auth-manager';
import { sanitizeErrorMessage } from '../common/error-utils';
import { assistedByOf } from './collaboration/chat';
import { RegisteredToolEntry, registeredToolsOf } from './tool-groups';
import { registerTool, SchemaShape, ToolArgs, ToolResult } from './tool-helper';
import { TOOL_HINTS } from './tool-hints';
import { declareToolMetadata, McpToolDeclaration, McpToolMetadata, toolMetadataOf } from './tool-metadata';

const logger = new Logger('ToolConventions');

/** The tenant's settings the conventions read. Unset, every tool behaves as it does today. */
export interface McpToolSettings {
	/** `FEATURE_AI_AGENTS` is on for the tenant. */
	aiAgentsFeature: boolean;
	/** `ai.mcp.previewByDefault`: with the feature on, an existing writing tool called without `preview` previews. */
	previewByDefault: boolean;
}

export type McpToolSettingsResolver = () => McpToolSettings | Promise<McpToolSettings>;

export const DEFAULT_TOOL_SETTINGS: Readonly<McpToolSettings> = Object.freeze({
	aiAgentsFeature: false,
	previewByDefault: false
});

const defaultSettingsResolver: McpToolSettingsResolver = () => DEFAULT_TOOL_SETTINGS;
let settingsResolver = defaultSettingsResolver;

/** Binds where the caller's tenant settings come from; called with nothing, today's behavior is restored. */
export function setToolSettingsResolver(resolver?: McpToolSettingsResolver): void {
	settingsResolver = resolver ?? defaultSettingsResolver;
}

/** The settings of the caller's tenant. A resolver that fails leaves today's behavior. */
export async function currentToolSettings(): Promise<McpToolSettings> {
	try {
		const settings = await settingsResolver();
		return { ...DEFAULT_TOOL_SETTINGS, ...settings };
	} catch (error) {
		logger.warn(`MCP tool settings unavailable, today's behavior applies: ${sanitizeErrorMessage(error)}`);
		return DEFAULT_TOOL_SETTINGS;
	}
}

/** The arguments the conventions add to a writing tool, never sent to its route. */
export interface WriteConventionArgs {
	preview?: boolean;
	idempotencyKey?: string;
	previewToken?: string;
}

const CONVENTION_ARGS: ReadonlySet<string> = new Set(['preview', 'idempotencyKey', 'previewToken']);

export const WRITE_CONVENTION_SCHEMA: SchemaShape = {
	preview: z
		.boolean()
		.default(true)
		.describe(
			'true (the default): answer the effects, warnings and a previewToken, writing nothing; false: commit'
		),
	idempotencyKey: z
		.string()
		.min(1)
		.max(128)
		.optional()
		.describe('Required with preview: false. The same key commits once; repeated, it answers the first result'),
	previewToken: z
		.string()
		.max(128)
		.optional()
		.describe(
			'The previewToken of the preview being committed: refused when it expired or the effects changed since'
		)
};

const PREVIEW_SENTENCE =
	' Answers a preview (effects, warnings, previewToken) and writes nothing unless called with preview: false and an idempotencyKey.';

/** The answer of a tool: the data as JSON text. */
function answerOf(data: unknown): ToolResult {
	return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

/** The arguments of a call without the ones the conventions add: what the route receives. */
export function requestOf(args: ToolArgs): ToolArgs {
	const entries = Object.entries(args).filter(([name]) => !CONVENTION_ARGS.has(name));
	return Object.fromEntries(entries);
}

function byKey([left]: [string, unknown], [right]: [string, unknown]): number {
	if (left < right) {
		return -1;
	}
	if (left > right) {
		return 1;
	}
	return 0;
}

function sortedValue(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(sortedValue);
	}
	if (value instanceof Date) {
		return value.toISOString();
	}
	const isObject = typeof value === 'object' && value !== null;
	if (!isObject) {
		return value;
	}
	const entries = Object.entries(value as Record<string, unknown>).sort(byKey);
	return Object.fromEntries(entries.map(([name, entry]) => [name, sortedValue(entry)]));
}

/** JSON whose object members are in key order, so equal values spell the same text. */
export function stableJson(value: unknown): string {
	return JSON.stringify(sortedValue(value));
}

/** The caller a preview token and an idempotency key belong to: the tenant and user of the call's credentials. */
function callerOf(): { tenantId: string; userId: string } {
	const { tenantId } = authManager.getDefaultParams();
	const userId = authManager.getUserId() ?? 'anonymous';
	return { tenantId: tenantId ?? '', userId };
}

/** How long a preview token commits unless `GAUZY_MCP_PREVIEW_TOKEN_TTL_SECONDS` says otherwise: 15 minutes. */
export const DEFAULT_PREVIEW_TOKEN_TTL_MS = 15 * 60 * 1000;

/** How long a preview token commits: `GAUZY_MCP_PREVIEW_TOKEN_TTL_SECONDS` when it is a positive whole number. */
export function previewTokenTtlMs(value: string | undefined = process.env.GAUZY_MCP_PREVIEW_TOKEN_TTL_SECONDS): number {
	const seconds = Number(value);
	if (Number.isSafeInteger(seconds) && seconds > 0) {
		return seconds * 1000;
	}
	return DEFAULT_PREVIEW_TOKEN_TTL_MS;
}

let processPreviewSecret: Buffer | undefined;

/**
 * The key preview tokens are signed with: `GAUZY_MCP_PREVIEW_SECRET` when it is set, else a random key made once per
 * process, so a token is then accepted only by the process that answered its preview, until it restarts.
 */
function previewSecret(): Buffer {
	const configured = process.env.GAUZY_MCP_PREVIEW_SECRET;
	if (configured) {
		return Buffer.from(configured, 'utf8');
	}
	processPreviewSecret ??= randomBytes(32);
	return processPreviewSecret;
}

function previewSignatureOf(tool: string, args: ToolArgs, effects: unknown, expiresAt: number): Buffer {
	const { tenantId, userId } = callerOf();
	const claims = stableJson({ tool, tenantId, userId, request: requestOf(args), effects, expiresAt });
	return createHmac('sha256', previewSecret()).update(claims).digest();
}

/**
 * The token of a preview, `<expiresAt>.<signature>`: an HMAC-SHA256, keyed by the server's secret, of the tool, the
 * caller's tenant and user, the request, the effects it previewed and the time it expires (milliseconds since 1970).
 * Nobody without the secret can make one, and it commits only for that caller, request and effects, until it expires.
 */
export function previewTokenOf(
	tool: string,
	args: ToolArgs,
	effects: unknown,
	expiresAt: number = Date.now() + previewTokenTtlMs()
): string {
	return `${expiresAt}.${previewSignatureOf(tool, args, effects, expiresAt).toString('hex')}`;
}

const PREVIEW_TOKEN = /^(\d{1,15})\.([0-9a-f]{64})$/;

/** Why a preview token cannot commit this call, or nothing when it can. */
export type PreviewTokenRefusal = 'malformed' | 'expired' | 'mismatch';

const PREVIEW_TOKEN_REFUSALS: Readonly<Record<PreviewTokenRefusal, string>> = {
	malformed: 'the previewToken is not one this server answered',
	expired: 'the preview expired',
	mismatch: 'the effects changed since the preview, or its previewToken was made for another caller or request'
};

/**
 * Checks a preview token against the call being committed: refused when this server did not sign it, when it expired,
 * or when it was signed for another tool, caller, request or other effects. The signatures are compared in constant
 * time.
 */
export function previewTokenRefusal(
	token: string,
	tool: string,
	args: ToolArgs,
	effects: unknown,
	now: number = Date.now()
): PreviewTokenRefusal | undefined {
	const parts = PREVIEW_TOKEN.exec(token);
	if (!parts) {
		return 'malformed';
	}
	const expiresAt = Number(parts[1]);
	if (expiresAt <= now) {
		return 'expired';
	}
	const given = Buffer.from(parts[2], 'hex');
	const expected = previewSignatureOf(tool, args, effects, expiresAt);
	if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
		return 'mismatch';
	}
	return undefined;
}

const assistedMark = new AsyncLocalStorage<string>();

/**
 * The client a write is being made with, while a tool that marks its writes as assisted runs: what the platform
 * shows next to the author of the record.
 */
export function currentAssistedMark(): string | undefined {
	return assistedMark.getStore();
}

/** How long a commit's idempotency key answers its first result. */
export const IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000;
const MOST_KEPT_COMMITS = 10_000;

interface FirstCommit {
	request: string;
	answer: Promise<ToolResult>;
	expiresAt: number;
}

const firstCommits = new Map<string, FirstCommit>();

/** A key is the caller's own: the same key from another user or tenant is another commit. */
function commitKeyOf(tool: string, idempotencyKey: string): string {
	const { tenantId, userId } = callerOf();
	return [tenantId, userId, tool, idempotencyKey].join('\u0000');
}

/** Every commit is kept for the same window, so the oldest kept is the first to expire. */
function forgetExpiredCommits(now: number): void {
	for (const [key, commit] of firstCommits) {
		if (commit.expiresAt > now) {
			return;
		}
		firstCommits.delete(key);
	}
}

function firstCommitOf(key: string): FirstCommit | undefined {
	forgetExpiredCommits(Date.now());
	return firstCommits.get(key);
}

function keepFirstCommit(key: string, commit: FirstCommit): void {
	const [oldest] = firstCommits.keys();
	const full = firstCommits.size >= MOST_KEPT_COMMITS;
	if (full && oldest !== undefined) {
		firstCommits.delete(oldest);
	}
	firstCommits.set(key, commit);
}

/** What a writing tool would do: the records it would create, change or remove, what it would send, and warnings. */
export interface WritePreview {
	effects: unknown;
	warnings?: readonly string[];
}

/** What a commit receives besides the tool's arguments. */
export interface WriteCommitContext {
	/** The name the record is marked with as written with an assistant: the MCP client's own. */
	assistedBy: string;
	/** The caller's key: a route that takes one gets it too. */
	idempotencyKey: string;
}

export interface WriteToolDefinition<A extends ToolArgs> {
	/** Lower snake case, unique across groups, naming the object it acts on. */
	name: string;
	description: string;
	/** The tool's own inputs; `preview`, `idempotencyKey` and `previewToken` are added. */
	schema: SchemaShape;
	metadata: McpToolDeclaration;
	annotations: ToolAnnotations;
	/** Computes the effects of the call; writes nothing. */
	preview: (args: A) => Promise<WritePreview>;
	/** Makes the call through the declared route. */
	commit: (args: A, context: WriteCommitContext) => Promise<unknown>;
	/**
	 * What a commit refused for its previewToken advises, after saying that this call wrote nothing: "Preview again."
	 * unless the tool states more, as one must whose route answers a key's earlier write, which the preview read again
	 * already shows done.
	 */
	staleTokenAdvice?: string;
}

export interface ReadToolDefinition<A extends ToolArgs> {
	name: string;
	description: string;
	schema: SchemaShape;
	metadata: Omit<McpToolDeclaration, 'derivedEffects'>;
	read: (args: A) => Promise<unknown>;
}

/** Registers a new tool that reads, with the metadata it declares. */
export function registerReadTool<A extends ToolArgs>(server: McpServer, definition: ReadToolDefinition<A>): void {
	declareToolMetadata(definition.name, {
		...definition.metadata,
		writes: false,
		preview: 'none',
		derivedEffects: false,
		legacy: false
	});
	const read = async (args: A) => {
		const data = await definition.read(args);
		return answerOf(data);
	};
	registerTool(server, definition.name, definition.description, definition.schema, read, TOOL_HINTS.readOnly);
}

/** Refuses a tool with an input of its own under a name of the conventions, which its route would never receive. */
function refuseConventionInputs(tool: string, inputs: readonly string[]): void {
	const clashing = inputs.filter((name) => CONVENTION_ARGS.has(name));
	if (clashing.length > 0) {
		throw new Error(`MCP tool '${tool}': ${clashing.join(', ')} belong to the write conventions`);
	}
}

function refuseUnfitWriteTool<A extends ToolArgs>(definition: WriteToolDefinition<A>): void {
	refuseConventionInputs(definition.name, Object.keys(definition.schema));
	if (definition.annotations.readOnlyHint === true) {
		throw new Error(`MCP tool '${definition.name}' writes: its hints cannot say it only reads`);
	}
}

async function answerPreview<A extends ToolArgs>(definition: WriteToolDefinition<A>, args: A): Promise<ToolResult> {
	const preview = await definition.preview(args);
	const previewToken = previewTokenOf(definition.name, args, preview.effects);
	return answerOf({ preview: true, effects: preview.effects, warnings: preview.warnings ?? [], previewToken });
}

async function refuseStalePreview<A extends ToolArgs & WriteConventionArgs>(
	definition: WriteToolDefinition<A>,
	args: A
): Promise<void> {
	if (!args.previewToken) {
		return;
	}
	const preview = await definition.preview(args);
	const refusal = previewTokenRefusal(args.previewToken, definition.name, args, preview.effects);
	if (refusal) {
		const advice = definition.staleTokenAdvice ?? 'Preview again.';
		throw new Error(`${definition.name}: ${PREVIEW_TOKEN_REFUSALS[refusal]}, nothing was written. ${advice}`);
	}
}

async function commitOnce<A extends ToolArgs & WriteConventionArgs>(
	server: McpServer,
	definition: WriteToolDefinition<A>,
	args: A,
	idempotencyKey: string
): Promise<ToolResult> {
	await refuseStalePreview(definition, args);
	const assistedBy = assistedByOf(server);
	const result = await assistedMark.run(assistedBy, () => definition.commit(args, { assistedBy, idempotencyKey }));
	return answerOf({ preview: false, committed: true, result });
}

function repeatedCommit(tool: string, first: FirstCommit, request: string): Promise<ToolResult> {
	if (first.request !== request) {
		throw new Error(`${tool}: this idempotencyKey was used for another request. Use a new key.`);
	}
	return first.answer;
}

async function answerCommit<A extends ToolArgs & WriteConventionArgs>(
	server: McpServer,
	definition: WriteToolDefinition<A>,
	args: A
): Promise<ToolResult> {
	const idempotencyKey = args.idempotencyKey;
	if (!idempotencyKey) {
		throw new Error(`${definition.name}: a commit (preview: false) needs an idempotencyKey. Nothing was written.`);
	}
	const key = commitKeyOf(definition.name, idempotencyKey);
	const request = stableJson(requestOf(args));
	const first = firstCommitOf(key);
	if (first) {
		return repeatedCommit(definition.name, first, request);
	}
	const answer = commitOnce(server, definition, args, idempotencyKey);
	keepFirstCommit(key, { request, answer, expiresAt: Date.now() + IDEMPOTENCY_WINDOW_MS });
	try {
		return await answer;
	} catch (error) {
		// A failed commit wrote nothing the key could answer: the same key may try again.
		firstCommits.delete(key);
		throw error;
	}
}

/**
 * Registers a new tool that writes, sends, posts, confirms or deletes. Called without `preview: false` it answers the
 * effects, warnings and a preview token and writes nothing. `preview: false` with an idempotency key commits: a token
 * that expired, or no longer matches the caller, request or effects, is refused, and a repeated key answers the first
 * result.
 */
export function registerWriteTool<A extends ToolArgs>(server: McpServer, definition: WriteToolDefinition<A>): void {
	refuseUnfitWriteTool(definition);
	declareToolMetadata(definition.name, { ...definition.metadata, writes: true, preview: 'domain', legacy: false });
	const schema = { ...definition.schema, ...WRITE_CONVENTION_SCHEMA };
	const description = `${definition.description}${PREVIEW_SENTENCE}`;
	const answer = async (args: A & WriteConventionArgs) => {
		const commits = args.preview === false;
		if (commits) {
			return answerCommit(server, definition, args);
		}
		return answerPreview(definition, args);
	};
	registerTool(server, definition.name, description, schema, answer, definition.annotations);
}

const GENERIC_PREVIEW_WARNING =
	'A generic preview: it shows the request the tool would send, not the records the route would change.';
const DERIVED_EFFECTS_WARNING =
	'The route derives further records on the server (postings, generated lines, open items or sends) that this preview does not show.';

/**
 * Whether a call of a writing tool that predates the conventions previews: when the caller asks with `preview: true`,
 * or omits `preview` for a tenant that has the feature on and previews by default. Otherwise it commits as today.
 */
export function previewsLegacyCall(args: WriteConventionArgs, settings: McpToolSettings): boolean {
	if (args.preview === true) {
		return true;
	}
	const previewsByDefault = settings.aiAgentsFeature && settings.previewByDefault;
	const previewOmitted = args.preview === undefined;
	return previewsByDefault && previewOmitted;
}

/**
 * A name whose value is a secret, such as the password of `login` or the one in the data of `create_employee`: a
 * preview is shown and kept, so it hides it.
 */
const SECRET_NAME = /password|secret|token|credential|authorization|api[-_]?key|private[-_]?key|^(auth|hash)$/i;

/** The request as a preview shows it: the secrets hidden at any depth, everything else as it would be sent. */
function shownRequestOf(request: ToolArgs): ToolArgs {
	const hideSecret = (name: string, value: unknown) => (SECRET_NAME.test(name) ? '[REDACTED]' : value);
	return JSON.parse(JSON.stringify(request, hideSecret));
}

function answerGenericPreview(name: string, metadata: McpToolMetadata, args: ToolArgs): ToolResult {
	const request = requestOf(args);
	const warnings = [GENERIC_PREVIEW_WARNING];
	if (metadata.derivedEffects) {
		warnings.push(DERIVED_EFFECTS_WARNING);
	}
	const previewToken = previewTokenOf(name, args, request);
	return answerOf({
		preview: true,
		generic: true,
		route: metadata.route ?? null,
		request: shownRequestOf(request),
		warnings,
		previewToken
	});
}

/**
 * Wraps the callback of a writing tool that predates the conventions. Called without `preview` it commits as today,
 * marked as assisted only for a tenant with the feature on; previewing, it answers the request it would send.
 */
export function withLegacyWriteConventions<A extends ToolArgs>(
	server: McpServer,
	name: string,
	metadata: McpToolMetadata,
	callback: (args: A) => Promise<ToolResult>
): (args: A & WriteConventionArgs) => Promise<ToolResult> {
	return async (args) => {
		const settings = await currentToolSettings();
		if (previewsLegacyCall(args, settings)) {
			return answerGenericPreview(name, metadata, args);
		}
		const commit = () => callback(requestOf(args) as A);
		if (!settings.aiAgentsFeature) {
			return commit();
		}
		return assistedMark.run(assistedByOf(server), commit);
	};
}

/** The input the conventions add to a writing tool that predates them; left out, the call commits as it always did. */
const LEGACY_PREVIEW_INPUT: SchemaShape = {
	preview: z
		.boolean()
		.optional()
		.describe(
			'true: show the request and write nothing; false: write; omitted: write, unless the tenant previews by default'
		)
};

/** A registered tool as the SDK keeps it: its input schema, and the function it calls with the parsed arguments. */
interface RegisteredWritingTool extends RegisteredToolEntry {
	inputSchema?: z.core.$ZodObject;
	handler: (...args: unknown[]) => Promise<ToolResult>;
}

function addLegacyPreview(
	server: McpServer,
	name: string,
	tool: RegisteredWritingTool,
	metadata: McpToolMetadata
): void {
	const { inputSchema, handler } = tool;
	const ownInputs = inputSchema ?? z.object({});
	refuseConventionInputs(name, Object.keys(ownInputs._zod.def.shape));
	// Some tools are registered with a schema the SDK built, which has no `extend` of its own
	tool.inputSchema = z.core.util.extend(ownInputs, LEGACY_PREVIEW_INPUT);
	tool.handler = (args, extra) => {
		// The SDK calls a tool without inputs with what it knows of the call alone
		const commit = (request: ToolArgs) => (inputSchema ? handler(request, extra) : handler(extra));
		return withLegacyWriteConventions(server, name, metadata, commit)(args as ToolArgs);
	};
}

/**
 * Makes the writing tools of a group that predate the conventions accept `preview`, once the group is registered. Their
 * names, descriptions and hints stay as they are, as do the tools that only read and the ones that declared their
 * metadata, whose previews are their own.
 */
export function acceptLegacyPreviews(server: McpServer, group: string, names: readonly string[]): void {
	const registered = registeredToolsOf(server);
	for (const name of names) {
		const tool = registered[name] as RegisteredWritingTool;
		const metadata = toolMetadataOf(name, tool.annotations, group);
		const predatesConventions = metadata.writes && metadata.legacy;
		if (predatesConventions) {
			addLegacyPreview(server, name, tool, metadata);
		}
	}
}
