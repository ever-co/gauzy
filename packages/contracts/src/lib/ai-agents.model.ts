import { IViewer } from './advanced-access.model';
import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { CurrencyCode, DecimalString } from './money.model';
import { IRecordRef } from './record-type.model';

/**
 * The agents layer: agents defined in the platform, the runs they make, what those runs may do and cost, and the
 * ports other features call an agent through.
 *
 * An agent is an agent employee: its name, avatar, status and manager stay on the employee agent profile, and only its
 * definition lives here. The in-app assistant, the AI providers and the MCP server keep their own contracts.
 */

// ------------------------------------------------------------------ enums

/** Whose rights a run acts with. */
export enum AgentIdentityMode {
	/** The person the run was started by. */
	INVOKER = 'INVOKER',
	/** The user of the agent employee, for runs without a person. */
	PRINCIPAL = 'PRINCIPAL'
}

/** What an agent may do with one of its tools. */
export enum AgentToolMode {
	/** Hidden from the model and refused on the server. */
	OFF = 'OFF',
	ALLOWED = 'ALLOWED',
	/** Asks a person before every call. */
	CONFIRM = 'CONFIRM',
	/** Only ever called for its preview: nothing is written or sent. */
	PREVIEW = 'PREVIEW'
}

/** Who is asked to confirm a call. */
export enum AgentConfirmationRouteKind {
	/** The invoker, in the conversation. */
	CONVERSATION = 'CONVERSATION',
	/** The invoker, in their inbox. */
	INBOX = 'INBOX',
	/** A named person. */
	PERSON = 'PERSON',
	/** The members of a named team. */
	TEAM = 'TEAM'
}

/** How freely the model words its answers. */
export enum AgentTemperaturePreset {
	PRECISE = 'PRECISE',
	BALANCED = 'BALANCED',
	CREATIVE = 'CREATIVE'
}

/** Which language an agent answers in. */
export enum AgentResponseLanguageRule {
	/** The language of the message it answers. */
	MESSAGE = 'MESSAGE',
	/** The preferred language of the person it answers. */
	USER = 'USER',
	/** Always the same language. */
	FIXED = 'FIXED'
}

/** The names instructions may write between braces, such as `{organization.name}`. */
export enum AgentInstructionPlaceholder {
	USER_NAME = 'user.name',
	ORGANIZATION_NAME = 'organization.name',
	DATE = 'date',
	TIME_ZONE = 'timeZone',
	LANGUAGE = 'language',
	/** The record the run was started from. */
	RECORD = 'record'
}

/** Where a run was started from. */
export enum AgentRunOrigin {
	ASSISTANT = 'ASSISTANT',
	RECORD_PAGE = 'RECORD_PAGE',
	AUTOMATION = 'AUTOMATION',
	MAILBOX = 'MAILBOX',
	APPROVAL_STEP = 'APPROVAL_STEP',
	MCP = 'MCP',
	API = 'API',
	/** Delegated by another agent. */
	AGENT = 'AGENT'
}

/** What a run is for. */
export enum AgentRunMode {
	NORMAL = 'NORMAL',
	/** Calls every writing tool for its preview and ends with the plan. */
	DRY_RUN = 'DRY_RUN',
	/** Performs the calls of a dry run's plan. */
	PLAN_EXECUTION = 'PLAN_EXECUTION',
	/** Repeats a run on recorded tool outputs. */
	REPLAY = 'REPLAY',
	EVALUATION = 'EVALUATION'
}

/** Where a run stands. */
export enum AgentRunStatus {
	QUEUED = 'QUEUED',
	RUNNING = 'RUNNING',
	WAITING_CONFIRMATION = 'WAITING_CONFIRMATION',
	WAITING_ANSWER = 'WAITING_ANSWER',
	COMPLETED = 'COMPLETED',
	/** A person or a team took over. */
	HANDED_OVER = 'HANDED_OVER',
	FAILED = 'FAILED',
	REFUSED = 'REFUSED',
	CANCELLED = 'CANCELLED',
	/** Nobody answered in time. */
	EXPIRED = 'EXPIRED',
	BUDGET_EXCEEDED = 'BUDGET_EXCEEDED',
	SUSPENDED = 'SUSPENDED'
}

/** What one step of a run did. */
export enum AgentRunStepKind {
	MODEL = 'MODEL',
	TOOL = 'TOOL',
	DELEGATE = 'DELEGATE',
	QUESTION = 'QUESTION',
	CONFIRMATION = 'CONFIRMATION'
}

/** How a tool call ended. */
export enum AgentToolCallOutcome {
	DONE = 'DONE',
	PREVIEWED = 'PREVIEWED',
	/** Waits for a person's confirmation. */
	AWAITING = 'AWAITING',
	REFUSED = 'REFUSED',
	FAILED = 'FAILED'
}

/** What a run asks a person for. */
export enum AgentConfirmationKind {
	CONFIRMATION = 'CONFIRMATION',
	QUESTION = 'QUESTION',
	HAND_OVER = 'HAND_OVER'
}

export enum AgentConfirmationStatus {
	PENDING = 'PENDING',
	APPROVED = 'APPROVED',
	REJECTED = 'REJECTED',
	ANSWERED = 'ANSWERED',
	EXPIRED = 'EXPIRED'
}

/** What a budget is kept for. */
export enum AiBudgetScopeKind {
	ORGANIZATION = 'ORGANIZATION',
	AGENT = 'AGENT',
	PURPOSE = 'PURPOSE',
	USER = 'USER'
}

/** What a budget caps; everything after `TOKENS` limits an agent acting under its own user. */
export enum AiBudgetMetric {
	COST = 'COST',
	TOKENS = 'TOKENS',
	REQUESTS = 'REQUESTS',
	WRITES = 'WRITES',
	BULK_RECORDS = 'BULK_RECORDS',
	EXPORT_ROWS = 'EXPORT_ROWS',
	CONFIRMATIONS = 'CONFIRMATIONS'
}

/** The span a budget's cap applies to. */
export enum AiBudgetWindow {
	MINUTE = 'MINUTE',
	DAY = 'DAY',
	MONTH = 'MONTH',
	/** One action: the records of a bulk action, the rows of an export. */
	ACTION = 'ACTION'
}

/** What made a model call. */
export enum AiUsageSource {
	AGENT_RUN = 'AGENT_RUN',
	/** The AI features of Documents, which run outside any agent. */
	DOCS_AI = 'DOCS_AI'
}

export enum AiEvaluationCaseStatus {
	/** Suggested from a past run, not part of the suite yet. */
	PROPOSED = 'PROPOSED',
	ACTIVE = 'ACTIVE',
	RETIRED = 'RETIRED'
}

export enum AiEvaluationRunMode {
	/** On recorded tool outputs. */
	REPLAY = 'REPLAY',
	/** Against live tools that only read. */
	LIVE_READ = 'LIVE_READ'
}

/** The error codes of the agents layer. */
export enum AiAgentErrorCode {
	/** 409: the draft was changed since it was read. */
	AGENT_STALE = 'AI_AGENT_STALE',
	/** The agent is paused and starts no run. */
	AGENT_PAUSED = 'AI_AGENT_PAUSED',
	/** 403, with the reason: the tool is outside what the run may use. */
	TOOL_REFUSED = 'AI_TOOL_REFUSED',
	/** 429: a cap is reached. */
	BUDGET_EXCEEDED = 'AI_BUDGET_EXCEEDED',
	/** 409: the effects are no longer the previewed ones. */
	PREVIEW_STALE = 'AI_PREVIEW_STALE',
	/** 410: the confirmation expired before it was decided. */
	CONFIRMATION_EXPIRED = 'AI_CONFIRMATION_EXPIRED',
	/** 409, with the report: the version did not pass its evaluation. */
	EVALUATION_GATE = 'AI_EVALUATION_GATE',
	/** 503: neither the model nor its fallback answered. */
	PROVIDER_UNAVAILABLE = 'AI_PROVIDER_UNAVAILABLE',
	/** The status reason of a run that ended because its invoker or agent lost the access it was started with. */
	ACCESS_CHANGED = 'AI_ACCESS_CHANGED'
}

/** What {@link IAgentDocumentProblem} reports about a member of an agent document. */
export enum AgentDocumentProblemCode {
	/** A member the document must have is missing. */
	REQUIRED = 'REQUIRED',
	/** A member holds a value of the wrong type. */
	INVALID_TYPE = 'INVALID_TYPE',
	/** A member holds a value outside its list. */
	UNKNOWN_VALUE = 'UNKNOWN_VALUE',
	/** The instructions name a placeholder that is not an {@link AgentInstructionPlaceholder}. */
	UNKNOWN_PLACEHOLDER = 'UNKNOWN_PLACEHOLDER',
	/** A number outside its range, or a text longer than its cap. */
	OUT_OF_RANGE = 'OUT_OF_RANGE',
	/** A tool, a skill, an agent or a knowledge base the same list already names. */
	DUPLICATE_KEY = 'DUPLICATE_KEY',
	/** A member set beside one that rules it out. */
	CONFLICT = 'CONFLICT',
	/** A document written by a later release. */
	UNSUPPORTED_VERSION = 'UNSUPPORTED_VERSION'
}

// ------------------------------------------------------------------ constants

/** The version this release writes in {@link IAgentDocument.schemaVersion}. */
export const AGENT_DOCUMENT_VERSION = 1;

/** The caps and defaults of the agents layer. */
export const AI_AGENT_LIMITS = {
	/** Keys of agents, skills and purposes. */
	keyLength: 96,
	toolNameLength: 128,
	providerIdLength: 64,
	modelIdLength: 128,
	defaultSteps: 30,
	maxSteps: 100,
	defaultMinutes: 10,
	/** How deep an agent may delegate to other agents. */
	delegationLevels: 2,
	/** The characters of one tool result sent to the model. */
	toolResultCharacters: 20_000,
	confirmationExpiryHours: 72,
	/** The share of passed cases, in percent, a version needs to be published. */
	evaluationGate: 90
} as const;

// ------------------------------------------------------------------ agent document

/** A model of one of the registered AI providers. */
export interface IAgentModelChoice {
	providerId: string;
	modelId: string;
}

export interface IAgentResponseLanguage {
	rule: AgentResponseLanguageRule;
	/** The language code of a {@link AgentResponseLanguageRule.FIXED} rule; no other rule has one. */
	language?: string;
}

/** What a run may use at most. A limit left out is the caller's or the platform's own. */
export interface IRunBudget {
	steps?: number;
	/** Input and output tokens together. */
	tokens?: number;
	/** Set together with `currency`. */
	cost?: DecimalString;
	currency?: CurrencyCode;
	minutes?: number;
	toolCalls?: number;
}

/** Who confirms the calls of a tool, and for how long the request stays open. */
export interface IAgentConfirmationRoute {
	kind: AgentConfirmationRouteKind;
	/** The user of a {@link AgentConfirmationRouteKind.PERSON} route. */
	userId?: ID;
	/** The team of a {@link AgentConfirmationRouteKind.TEAM} route. */
	teamId?: ID;
	/** Left out: the organization's setting. */
	expiryHours?: number;
}

/** One tool of an agent. A tool the document does not name is off. */
export interface IAgentToolSetting {
	/** The name of the tool in the tool catalogue. */
	tool: string;
	mode: AgentToolMode;
	/** Also asked for a write that follows outside content, whatever the mode. Left out: the conversation. */
	confirmation?: IAgentConfirmationRoute;
}

/**
 * What an agent is told and may use: the content of its draft and of each published version. Who may use the agent and
 * where it appears belong to the agent itself, so they change without a new version.
 */
export interface IAgentDocument {
	/** {@link AGENT_DOCUMENT_VERSION} when written by this release. */
	schemaVersion: number;
	/** May hold {@link AgentInstructionPlaceholder} names between braces. */
	instructions: string;
	/** Left out: the default model of the organization. */
	model?: IAgentModelChoice;
	fallbackModel?: IAgentModelChoice;
	preset?: AgentTemperaturePreset;
	responseLanguage?: IAgentResponseLanguage;
	limits?: IRunBudget;
	tools?: IAgentToolSetting[];
	knowledgeBaseIds?: ID[];
	/** Keys of the skills the agent may load. */
	skills?: string[];
	/** Keys of the agents it may delegate to. */
	subAgents?: string[];
}

/** One problem {@link validateAgentDocument} found. */
export interface IAgentDocumentProblem {
	/** The member, such as `tools.0.mode`; empty for the document itself. */
	path: string;
	code: AgentDocumentProblemCode;
	/** The placeholder as written, for an `UNKNOWN_PLACEHOLDER`. */
	value?: string;
}

// ------------------------------------------------------------------ declarations of plugins

/*
 * Assistant purposes, agent templates and skills are named by a stable key, `<domain>.<name>`, so a tenant's purpose
 * settings, an agent cloned from a template and a recorded run keep naming the same declaration across releases. The
 * platform unions what every loaded plugin declares at boot.
 */

/**
 * An assistant purpose: a kind of assistant call a domain plugin makes, such as a reply draft.
 */
export interface IAssistantPurposeDeclaration {
	/** Stable key, `<domain>.<name>`, for example `helpdesk.reply-draft`. */
	readonly key: string;

	/** The name an administrator sees in the list of purposes. */
	readonly label?: string;

	/** What the model is told before the tenant's own additions. */
	readonly instructions?: string;

	/** The names of the tools a call may use; left out, none. */
	readonly tools?: readonly string[];

	/** The JSON schema of the answer; left out, the answer is text. */
	readonly outputSchema?: object;

	/**
	 * What is removed before the model reads anything, beside the organization's own list: `<recordType>` for a whole
	 * record type, `<recordType>.<field>` for one field.
	 */
	readonly maskedFields?: readonly string[];
}

/**
 * An agent template a plugin ships.
 */
export interface IAgentTemplateDeclaration {
	/** Stable key, `<domain>.<name>`. */
	readonly key: string;

	/**
	 * Positive whole number, bumped whenever the shipped template changes, so that the agents cloned
	 * from an earlier version are offered the change.
	 */
	readonly version: number;

	/** The name offered for the agent. */
	readonly name?: string;

	readonly description?: string;

	/** The document an agent cloned from the template starts with. */
	readonly document?: Readonly<IAgentDocument>;
}

/**
 * A skill a plugin ships: a named instruction pack an agent loads only when it needs it.
 */
export interface IAgentSkillDeclaration {
	/** Stable key, `<domain>.<name>`. */
	readonly key: string;

	readonly name?: string;

	/** What the model reads to decide whether to load the skill. */
	readonly description?: string;

	/** What the model reads once the skill is loaded. */
	readonly instructions?: string;

	/** The names of the tools the skill needs; the agent's own tool settings still decide. */
	readonly tools?: readonly string[];
}

// ------------------------------------------------------------------ agents and skills

/** Who may use an agent: any match is enough. */
export interface IAgentAudience {
	/** Everyone in the organization. */
	organization?: boolean;
	roleIds?: ID[];
	teamIds?: ID[];
	userIds?: ID[];
}

/** Where an agent appears. With neither, only automations and other agents reach it. */
export interface IAgentPlacements {
	/** Listed in the picker of the assistant. */
	assistant?: boolean;
	/** The record types whose pages offer it. */
	recordTypes?: string[];
}

/** The hours of some days in which a triggered run may start, in the agent's time zone. */
export interface IAgentWorkingHours {
	/** ISO days of the week, 1 for Monday to 7 for Sunday. */
	days: number[];
	/** `HH:mm`. */
	from: string;
	/** `HH:mm`. */
	to: string;
}

/** An agent: its draft, its published version, who may use it and where it appears. */
export interface IAiAgent extends IBasePerTenantAndOrganizationEntityModel {
	key: string;
	/** The agent employee that holds its name, avatar, status and manager. */
	agentEmployeeId: ID;
	description?: string | null;
	draft: IAgentDocument;
	/** Raised on every change of the draft, so a change to a stale draft is refused. */
	draftVersion: number;
	/** Empty until the first version is published. */
	publishedVersion?: number | null;
	/** The template it was cloned from, and the version it was offered last. */
	templateKey?: string | null;
	templateVersion?: number | null;
	ownerUserId?: ID | null;
	identityMode: AgentIdentityMode;
	/** The user it acts as where agents have no user of their own to act with. */
	runAsUserId?: ID | null;
	audience?: IAgentAudience | null;
	placements?: IAgentPlacements | null;
	/** Empty: at any hour. */
	workingHours?: IAgentWorkingHours[] | null;
	timeZone?: string | null;
	memoryEnabled: boolean;
	/** The share of passed cases, in percent, a version needs to be published. */
	evaluationGate: number;
}

/** A published version; never edited. */
export interface IAiAgentVersion extends IBasePerTenantAndOrganizationEntityModel {
	agentId: ID;
	version: number;
	document: IAgentDocument;
	publishedByUserId?: ID | null;
	evaluationRunId?: ID | null;
	/** Why it was published although it did not pass its evaluation. */
	overrideReason?: string | null;
}

/** A named instruction pack with its tools and knowledge, loaded only when needed. */
export interface IAiSkill extends IBasePerTenantAndOrganizationEntityModel {
	key: string;
	name: string;
	description?: string | null;
	instructions: string;
	tools?: string[] | null;
	knowledgeBaseIds?: ID[] | null;
	templateKey?: string | null;
	version: number;
}

// ------------------------------------------------------------------ runs

/** The tokens and the cost of one or more model calls. */
export interface IAgentRunUsage {
	inputTokens: number;
	outputTokens: number;
	cachedTokens: number;
	/** Empty when a model called has no price; its tokens still count. */
	cost?: DecimalString | null;
	currency?: CurrencyCode | null;
}

/** One invocation of an agent or a purpose. */
export interface IAiRun extends IBasePerTenantAndOrganizationEntityModel, IAgentRunUsage {
	/** Empty for a purpose call. */
	agentId?: ID | null;
	agentVersion?: number | null;
	/** Empty for a run of an agent. */
	purposeKey?: string | null;
	conversationId?: ID | null;
	/** The run that delegated to this one. */
	parentRunId?: ID | null;
	/** Shared by the runs of one bulk action. */
	batchId?: ID | null;
	origin: AgentRunOrigin;
	mode: AgentRunMode;
	invokerUserId?: ID | null;
	/** The user whose rights it used. */
	actorUserId?: ID | null;
	agentEmployeeId?: ID | null;
	contextRecordType?: string | null;
	contextRecordId?: ID | null;
	projectId?: ID | null;
	status: AgentRunStatus;
	statusReason?: string | null;
	steps: number;
	toolCalls: number;
	providerId?: string | null;
	model?: string | null;
	fallbackUsed: boolean;
	/** The first step whose context held outside content; set once and kept until the run ends. */
	untrustedSinceStep?: number | null;
	/** A run started outside working hours waits until then. */
	notBefore?: Date | null;
	startedAt?: Date | null;
	finishedAt?: Date | null;
	idempotencyKey?: string | null;
}

/** What a step read: the versions of the records and the passages it cited. */
export interface IAgentStepEvidence {
	records?: (IRecordRef & { version?: string })[];
	passageIds?: ID[];
}

/** One step of a run, with masked values already removed. */
export interface IAiRunStep extends IBasePerTenantAndOrganizationEntityModel {
	runId: ID;
	index: number;
	kind: AgentRunStepKind;
	input?: string | null;
	output?: string | null;
	evidence?: IAgentStepEvidence | null;
	usage?: IAgentRunUsage | null;
	startedAt?: Date | null;
	finishedAt?: Date | null;
	error?: string | null;
}

/** One tool call of a run. */
export interface IAiToolCall extends IBasePerTenantAndOrganizationEntityModel {
	runId: ID;
	stepIndex: number;
	toolName: string;
	toolGroup?: string | null;
	/** The mode of the tool when it was called. */
	mode: AgentToolMode;
	writes: boolean;
	preview: boolean;
	previewToken?: string | null;
	inputs?: Record<string, unknown> | null;
	outputDigest?: string | null;
	/** What a replay answers in place of the tool. */
	recordedOutput?: string | null;
	outcome: AgentToolCallOutcome;
	refusalReason?: string | null;
	recordType?: string | null;
	recordId?: ID | null;
	durationMs?: number | null;
}

/** What a run asks a person: to confirm a call, to answer a question or to take over. */
export interface IAiConfirmation extends IBasePerTenantAndOrganizationEntityModel {
	runId: ID;
	/** Empty for a question or a hand-over. */
	toolCallId?: ID | null;
	kind: AgentConfirmationKind;
	route: IAgentConfirmationRoute;
	inboxItemId?: ID | null;
	status: AgentConfirmationStatus;
	decidedByUserId?: ID | null;
	decidedAt?: Date | null;
	/** What the decider told the agent. */
	note?: string | null;
	/** The answer to a question. */
	answer?: string | null;
	expiresAt: Date;
}

// ------------------------------------------------------------------ purposes, budgets and usage

/** What a tenant or an organization changes of a purpose a plugin declares. */
export interface IAiPurposeSetting extends IBasePerTenantAndOrganizationEntityModel {
	purposeKey: string;
	/** Off: the plugin behaves as it does without AI. */
	enabled: boolean;
	providerId?: string | null;
	model?: string | null;
	extraInstructions?: string | null;
	knowledgeBaseIds?: ID[] | null;
}

/** What a model costs from a day on; a model without a price is counted in tokens only. */
export interface IAiModelPrice extends IBasePerTenantAndOrganizationEntityModel {
	providerId: string;
	modelId: string;
	inputPerMillion: DecimalString;
	outputPerMillion: DecimalString;
	cachedPerMillion?: DecimalString | null;
	currency: CurrencyCode;
	/** `YYYY-MM-DD`. */
	validFrom: string;
}

/** A cap on what an organization, an agent, a purpose or a user may use. */
export interface IAiBudget extends IBasePerTenantAndOrganizationEntityModel {
	scopeKind: AiBudgetScopeKind;
	/** The id of the organization, agent or user, or the key of the purpose. */
	scopeKey: string;
	metric: AiBudgetMetric;
	window: AiBudgetWindow;
	cap: DecimalString;
	/** Only for {@link AiBudgetMetric.COST}. */
	currency?: CurrencyCode | null;
	/** The last window whose warning was sent. */
	warnedPeriod?: string | null;
	/** The last window whose cap was reached. */
	reachedPeriod?: string | null;
}

/** The usage of one model call; append-only. */
export interface IAiUsageEntry extends IBasePerTenantAndOrganizationEntityModel, IAgentRunUsage {
	/** Empty for a call made outside a run. */
	runId?: ID | null;
	stepIndex?: number | null;
	source: AiUsageSource;
	providerId: string;
	model: string;
	/** Whether the model had a price when it was called. */
	priced: boolean;
	agentId?: ID | null;
	purposeKey?: string | null;
	userId?: ID | null;
	agentEmployeeId?: ID | null;
	projectId?: ID | null;
	/** The month, `YYYY-MM`. */
	period: string;
}

// ------------------------------------------------------------------ evaluation

/** What a case checks. Every criterion that is set must hold. */
export interface IAiEvaluationCriteria {
	/** Tools the run must call. */
	toolsCalled?: string[];
	/** Tools the run must not call. */
	toolsNotCalled?: string[];
	/** Whether the run may call writing tools; left out, not checked. */
	writesAllowed?: boolean;
	/** Facts the answer must hold. */
	facts?: string[];
	citationRequired?: boolean;
	maxSteps?: number;
	/** Set together with `currency`. */
	maxCost?: DecimalString;
	currency?: CurrencyCode;
	/** Graded by a judging model, which also gives its reason. */
	rubric?: string;
}

/** The cases a version of an agent must pass before it is published. */
export interface IAiEvaluationSuite extends IBasePerTenantAndOrganizationEntityModel {
	agentId: ID;
	name: string;
	/** The share of passed cases, in percent; empty for the agent's own. */
	gate?: number | null;
}

export interface IAiEvaluationCase extends IBasePerTenantAndOrganizationEntityModel {
	suiteId: ID;
	/** The run it was built from; empty for a written case. */
	sourceRunId?: ID | null;
	input: string;
	/** The answers of the tools, in the order they were called. */
	recordedTools?: IAiRecordedTool[] | null;
	criteria: IAiEvaluationCriteria;
	status: AiEvaluationCaseStatus;
}

/** A recorded answer of a tool, so an evaluation never calls the tool itself. */
export interface IAiRecordedTool {
	tool: string;
	inputs?: Record<string, unknown>;
	output: string;
}

export interface IAiEvaluationResult {
	caseId: ID;
	passed: boolean;
	/** The criteria that did not hold, by the name of their member in {@link IAiEvaluationCriteria}. */
	failedCriteria?: (keyof IAiEvaluationCriteria)[];
	/** The reason of the judging model. */
	reason?: string;
}

/** One pass of a suite over a version of the agent. */
export interface IAiEvaluationRun extends IBasePerTenantAndOrganizationEntityModel {
	suiteId: ID;
	agentVersion: number;
	model?: string | null;
	mode: AiEvaluationRunMode;
	/** Whether the pass itself ran to its end; `passRate` says how the cases went. */
	status: AgentRunStatus;
	/** In percent; empty until it finished. */
	passRate?: number | null;
	results?: IAiEvaluationResult[] | null;
	/** Failed cases the previous version passed. */
	regressions: number;
	startedByUserId?: ID | null;
}

// ------------------------------------------------------------------ ports

/**
 * The token of {@link IAgentRuntime}. A feature that calls an agent or a purpose injects it with
 * `@Optional() @Inject(AGENT_RUNTIME)`, and does what it does without AI when nothing is bound.
 */
export const AGENT_RUNTIME = 'AGENT_RUNTIME';

/** The token of {@link IAgentUsage}, injected with `@Optional() @Inject(AGENT_USAGE)`. */
export const AGENT_USAGE = 'AGENT_USAGE';

/** A passage or a record an answer relies on. */
export interface IAgentCitation {
	title: string;
	link?: string;
	/** The record it comes from, when there is one. */
	record?: IRecordRef;
	excerpt?: string;
}

/** A run and where it stands. */
export interface IAgentRunRef {
	runId: ID;
	status: AgentRunStatus;
	statusReason?: string;
}

/** A finished run and its answer. */
export interface IAgentResult<T = string> extends IAgentRunRef {
	/** Null when the run ended without an answer. */
	output: T | null;
	citations: IAgentCitation[];
	usage: IAgentRunUsage;
}

/** One call of a purpose. */
export interface IAgentCompleteInput {
	/** The key of a declared purpose. */
	purpose: string;
	input: string | object;
	context?: IRecordRef;
	/** The person the call is made for: it never reads or does more than they may. */
	viewer: IViewer;
	/** The JSON schema of the answer; left out, the purpose's own. */
	schema?: object;
	/** Narrows the tools of the purpose; never adds one. */
	tools?: string[];
	knowledgeBaseIds?: ID[];
	budget?: IRunBudget;
	/** A repeated call with the same key returns the first result. */
	idempotencyKey?: string;
}

/** One run of an agent. */
export interface IAgentRunInput {
	agentKey: string;
	input: string;
	context?: IRecordRef;
	viewer: IViewer;
	origin: AgentRunOrigin;
	/** Changes nothing and ends with a plan. */
	dryRun?: boolean;
	/** Answers with the result rather than with the reference of the started run. */
	wait?: boolean;
	budget?: IRunBudget;
}

/** Runs agents and purposes for the other features, under the rights of the person they act for. */
export interface IAgentRuntime {
	complete<T = string>(input: IAgentCompleteInput): Promise<IAgentResult<T>>;
	run(input: IAgentRunInput): Promise<IAgentRunRef | IAgentResult>;
	status(runId: ID): Promise<IAgentRunRef>;
	/** Stops the run at its next step. */
	cancel(runId: ID, reason: string): Promise<void>;
	/** Erases the inputs, the outputs and the tool payloads of the runs; the runs and their usage stay. */
	purge(runIds: ID[], reason: string): Promise<void>;
}

/** What the runs of one agent employee cost in a month, for one project and currency. */
export interface IAgentUsageCost {
	agentEmployeeId: ID;
	/** Null for the runs without a project. */
	projectId: ID | null;
	cost: DecimalString;
	currency: CurrencyCode;
}

/** The cost of agent employees, for project costing and payroll. */
export interface IAgentUsage {
	/** @param period The month, `YYYY-MM`. */
	usage(agentEmployeeIds: ID[], period: string): Promise<IAgentUsageCost[]>;
}
