import {
	AGENT_DOCUMENT_VERSION,
	AgentConfirmationKind,
	AgentConfirmationRouteKind,
	AgentConfirmationStatus,
	AgentDocumentProblemCode,
	AgentIdentityMode,
	AgentResponseLanguageRule,
	AgentRunMode,
	AgentRunOrigin,
	AgentRunStatus,
	AgentRunStepKind,
	AgentTemperaturePreset,
	AgentToolCallOutcome,
	AgentToolMode,
	AiAgentErrorCode,
	AiBudgetMetric,
	AiBudgetScopeKind,
	AiBudgetWindow,
	AiEvaluationCaseStatus,
	AiEvaluationRunMode,
	AiUsageSource,
	EmployeeAgentSourceEnum,
	IAgentDocument,
	validateAgentDocument
} from '../index';

const { CONFLICT, DUPLICATE_KEY, INVALID_TYPE, OUT_OF_RANGE, REQUIRED, UNKNOWN_PLACEHOLDER, UNKNOWN_VALUE } =
	AgentDocumentProblemCode;

const minimal: IAgentDocument = { schemaVersion: AGENT_DOCUMENT_VERSION, instructions: 'Answer in short sentences.' };

const complete: IAgentDocument = {
	schemaVersion: AGENT_DOCUMENT_VERSION,
	instructions:
		'You collect overdue invoices for {organization.name}. Today is {date} ({timeZone}). ' +
		'Greet {user.name} in {language} and start from {record}.',
	model: { providerId: 'anthropic', modelId: 'a-model' },
	fallbackModel: { providerId: 'openai', modelId: 'another-model' },
	preset: AgentTemperaturePreset.PRECISE,
	responseLanguage: { rule: AgentResponseLanguageRule.FIXED, language: 'fr' },
	limits: { steps: 100, tokens: 200_000, cost: '1.250000001', currency: 'EUR', minutes: 10, toolCalls: 40 },
	tools: [
		{ tool: 'invoices_list_overdue', mode: AgentToolMode.ALLOWED },
		{
			tool: 'payment_reminder_send',
			mode: AgentToolMode.CONFIRM,
			confirmation: { kind: AgentConfirmationRouteKind.PERSON, userId: 'user-1', expiryHours: 24 }
		},
		{
			tool: 'invoice_update',
			mode: AgentToolMode.PREVIEW,
			confirmation: { kind: AgentConfirmationRouteKind.TEAM, teamId: 'team-1' }
		},
		{ tool: 'invoice_delete', mode: AgentToolMode.OFF }
	],
	knowledgeBaseIds: ['knowledge-base-1'],
	skills: ['collections.tone'],
	subAgents: ['translator']
};

/** The problems of the minimal document with some members replaced, `undefined` removing one. */
const problemsWith = (members: Record<string, unknown>) => validateAgentDocument({ ...minimal, ...members });

describe('validateAgentDocument', () => {
	it('accepts a document with nothing but instructions', () => {
		expect(validateAgentDocument(minimal)).toEqual([]);
	});

	it('accepts a document that uses every member and every placeholder', () => {
		expect(validateAgentDocument(complete)).toEqual([]);
	});

	it('accepts a document read back from the text it is stored as', () => {
		expect(validateAgentDocument(JSON.parse(JSON.stringify(complete)))).toEqual([]);
	});

	it.each([[undefined], [null], ['text'], [[]], [1]])('refuses %p, which is no document', (document) => {
		expect(validateAgentDocument(document)).toEqual([{ path: '', code: INVALID_TYPE }]);
	});

	describe('the schema version', () => {
		it.each([
			[undefined, REQUIRED],
			['1', INVALID_TYPE],
			[1.5, INVALID_TYPE],
			[0, OUT_OF_RANGE]
		])('refuses %p', (schemaVersion, code) => {
			expect(problemsWith({ schemaVersion })).toEqual([{ path: 'schemaVersion', code }]);
		});

		it('does not judge the members of a document written by a later release', () => {
			const document = { schemaVersion: AGENT_DOCUMENT_VERSION + 1, instructions: 7, tools: 'all' };

			expect(validateAgentDocument(document)).toEqual([
				{ path: 'schemaVersion', code: AgentDocumentProblemCode.UNSUPPORTED_VERSION }
			]);
		});
	});

	describe('the instructions', () => {
		it.each([
			[undefined, REQUIRED],
			['   ', REQUIRED],
			[['a'], INVALID_TYPE]
		])('refuses %p', (instructions, code) => {
			expect(problemsWith({ instructions })).toEqual([{ path: 'instructions', code }]);
		});

		it('refuses every placeholder it does not know, once each', () => {
			const instructions = 'For {customer.name} of {organization.name}: {total}, again {total}.';

			expect(problemsWith({ instructions })).toEqual([
				{ path: 'instructions', code: UNKNOWN_PLACEHOLDER, value: 'customer.name' },
				{ path: 'instructions', code: UNKNOWN_PLACEHOLDER, value: 'total' }
			]);
		});

		it('leaves braces that hold no name alone', () => {
			expect(problemsWith({ instructions: 'Answer as {"total": 12} or {} or { date }.' })).toEqual([]);
		});
	});

	describe('the model', () => {
		it.each(['model', 'fallbackModel'])('needs a provider and a model in %s', (member) => {
			expect(problemsWith({ [member]: {} })).toEqual([
				{ path: `${member}.providerId`, code: REQUIRED },
				{ path: `${member}.modelId`, code: REQUIRED }
			]);
		});

		it('refuses names the run and usage records could not hold', () => {
			expect(problemsWith({ model: { providerId: 'p'.repeat(65), modelId: 'm'.repeat(129) } })).toEqual([
				{ path: 'model.providerId', code: OUT_OF_RANGE },
				{ path: 'model.modelId', code: OUT_OF_RANGE }
			]);
		});

		it('refuses names with a character PostgreSQL cannot store', () => {
			expect(problemsWith({ model: { providerId: 'open\u0000ai', modelId: 'a-model' } })).toEqual([
				{ path: 'model.providerId', code: INVALID_TYPE }
			]);
		});

		it('refuses a preset outside the list', () => {
			expect(problemsWith({ preset: 'WILD' })).toEqual([{ path: 'preset', code: UNKNOWN_VALUE }]);
		});
	});

	describe('the response language', () => {
		it.each([
			[{}, 'responseLanguage.rule', REQUIRED],
			[{ rule: 'ANY' }, 'responseLanguage.rule', UNKNOWN_VALUE],
			[{ rule: 'FIXED' }, 'responseLanguage.language', REQUIRED],
			[{ rule: 'USER', language: 'fr' }, 'responseLanguage.language', CONFLICT]
		])('refuses %p', (responseLanguage, path, code) => {
			expect(problemsWith({ responseLanguage })).toEqual([{ path, code }]);
		});
	});

	describe('the limits', () => {
		it.each([
			[{ steps: 101 }, 'limits.steps', OUT_OF_RANGE],
			[{ steps: 0 }, 'limits.steps', OUT_OF_RANGE],
			[{ tokens: 1.5 }, 'limits.tokens', INVALID_TYPE],
			[{ minutes: '10' }, 'limits.minutes', INVALID_TYPE],
			[{ toolCalls: -1 }, 'limits.toolCalls', OUT_OF_RANGE],
			[{ cost: '2.50' }, 'limits.currency', REQUIRED],
			[{ currency: 'EUR' }, 'limits.cost', REQUIRED],
			[{ cost: 2.5, currency: 'EUR' }, 'limits.cost', INVALID_TYPE],
			[{ cost: '-2.50', currency: 'EUR' }, 'limits.cost', INVALID_TYPE],
			[{ cost: '0.0000000001', currency: 'EUR' }, 'limits.cost', INVALID_TYPE],
			[{ cost: '0.00', currency: 'EUR' }, 'limits.cost', OUT_OF_RANGE],
			[{ cost: '2.50', currency: 'euro' }, 'limits.currency', INVALID_TYPE]
		])('refuses %p', (limits, path, code) => {
			expect(problemsWith({ limits })).toEqual([{ path, code }]);
		});
	});

	describe('the tools', () => {
		it.each([
			['all', 'tools', INVALID_TYPE],
			[['invoice_delete'], 'tools.0', INVALID_TYPE],
			[[{ mode: 'OFF' }], 'tools.0.tool', REQUIRED],
			[[{ tool: 't'.repeat(129), mode: 'OFF' }], 'tools.0.tool', OUT_OF_RANGE],
			[[{ tool: 'invoice\u0000_delete', mode: 'OFF' }], 'tools.0.tool', INVALID_TYPE],
			[[{ tool: 'invoice_delete' }], 'tools.0.mode', REQUIRED],
			[[{ tool: 'invoice_delete', mode: 'ASK' }], 'tools.0.mode', UNKNOWN_VALUE]
		])('refuses %p', (tools, path, code) => {
			expect(problemsWith({ tools })).toEqual([{ path, code }]);
		});

		it('refuses a tool set twice, whose mode would depend on the order', () => {
			const tools = [
				{ tool: 'invoice_delete', mode: 'OFF' },
				{ tool: 'invoice_delete', mode: 'ALLOWED' }
			];

			expect(problemsWith({ tools })).toEqual([{ path: 'tools.1.tool', code: DUPLICATE_KEY }]);
		});

		it.each([
			[{}, 'kind', REQUIRED],
			[{ kind: 'ANYONE' }, 'kind', UNKNOWN_VALUE],
			[{ kind: 'PERSON' }, 'userId', REQUIRED],
			[{ kind: 'TEAM' }, 'teamId', REQUIRED],
			[{ kind: 'INBOX', userId: 'user-1' }, 'userId', CONFLICT],
			[{ kind: 'PERSON', userId: 'user-1', teamId: 'team-1' }, 'teamId', CONFLICT],
			[{ kind: 'CONVERSATION', expiryHours: 0 }, 'expiryHours', OUT_OF_RANGE]
		])('refuses the confirmation route %p', (confirmation, member, code) => {
			const tools = [{ tool: 'invoice_delete', mode: 'CONFIRM', confirmation }];

			expect(problemsWith({ tools })).toEqual([{ path: `tools.0.confirmation.${member}`, code }]);
		});
	});

	describe.each(['knowledgeBaseIds', 'skills', 'subAgents'])('the list %s', (member) => {
		it.each([
			['one', '', INVALID_TYPE],
			[[1], '.0', INVALID_TYPE],
			[[' '], '.0', REQUIRED],
			[['k'.repeat(97)], '.0', OUT_OF_RANGE],
			[['one\u0000'], '.0', INVALID_TYPE],
			[['one', 'two', 'one'], '.2', DUPLICATE_KEY]
		])('refuses %p', (keys, suffix, code) => {
			expect(problemsWith({ [member]: keys })).toEqual([{ path: `${member}${suffix}`, code }]);
		});
	});

	it('reports every problem of a document, in its order', () => {
		const document = { schemaVersion: 1, instructions: '{unknown}', limits: { steps: 500 }, skills: 'all' };

		expect(validateAgentDocument(document).map(({ path }) => path)).toEqual([
			'instructions',
			'limits.steps',
			'skills'
		]);
	});
});

describe('the value lists of the agents layer', () => {
	/** The width of the column that stores each list. */
	it.each([
		['identity mode', AgentIdentityMode, 16],
		['run origin', AgentRunOrigin, 16],
		['run mode', AgentRunMode, 16],
		['run status', AgentRunStatus, 24],
		['step kind', AgentRunStepKind, 16],
		['tool mode', AgentToolMode, 16],
		['tool call outcome', AgentToolCallOutcome, 16],
		['confirmation kind', AgentConfirmationKind, 16],
		['confirmation status', AgentConfirmationStatus, 16],
		['budget scope', AiBudgetScopeKind, 16],
		['budget metric', AiBudgetMetric, 16],
		['budget window', AiBudgetWindow, 6],
		['usage source', AiUsageSource, 16],
		['evaluation case status', AiEvaluationCaseStatus, 16],
		['evaluation run mode', AiEvaluationRunMode, 16]
	])('stores every %s under its own name, in its column', (_list, enumeration: Record<string, string>, width) => {
		for (const [name, value] of Object.entries(enumeration)) {
			expect(value).toBe(name);
			expect(value.length).toBeLessThanOrEqual(width);
		}
	});

	it('prefixes every error code, so a client can tell them from the errors of other features', () => {
		const codes = Object.values(AiAgentErrorCode);

		expect(new Set(codes).size).toBe(codes.length);
		expect(codes.every((code) => /^AI_[A-Z]+(_[A-Z]+)*$/.test(code))).toBe(true);
	});

	it('names Gauzy as a source of agent employees beside Ever Works', () => {
		expect(Object.values(EmployeeAgentSourceEnum)).toEqual(['ever_works', 'gauzy']);
	});
});
