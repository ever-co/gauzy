import {
	AGENT_DOCUMENT_VERSION,
	AI_AGENT_LIMITS,
	AgentConfirmationRouteKind,
	AgentDocumentProblemCode,
	AgentInstructionPlaceholder,
	AgentResponseLanguageRule,
	AgentTemperaturePreset,
	AgentToolMode,
	IAgentDocumentProblem
} from './ai-agents.model';

type DocumentMembers = Record<string, unknown>;

/** A name between braces. Braces around anything else, such as a JSON example, are plain text. */
const PLACEHOLDER = /\{([A-Za-z][\w.]*)\}/g;

/** A cost the usage columns hold exactly. */
const COST = /^\d{1,14}(?:\.\d{1,9})?$/;

const CURRENCY = /^[A-Z]{3}$/;

/** A character PostgreSQL cannot store in a text column, so no name or key holds one. */
const NUL = '\u0000';

/** The limits that are whole numbers and have no upper bound of their own. */
const UNBOUNDED_LIMITS = ['tokens', 'minutes', 'toolCalls'] as const;

/**
 * Checks the shape of an agent document: required members, the type of every member, known values and placeholders,
 * caps, unique keys and members that rule each other out. It does not look anything up: whether a model, a tool, a
 * knowledge base, a skill or an agent of that name exists, and may be used, is checked where the document is saved.
 *
 * @param document A parsed document, as stored or as sent by a client.
 * @returns Every problem found, in document order; empty when the document is well formed.
 */
export function validateAgentDocument(document: unknown): IAgentDocumentProblem[] {
	const checker = new AgentDocumentChecker();
	checker.checkDocument(document);
	return checker.problems;
}

class AgentDocumentChecker {
	readonly problems: IAgentDocumentProblem[] = [];

	checkDocument(document: unknown): void {
		if (!isMembers(document)) {
			this.report('', AgentDocumentProblemCode.INVALID_TYPE);
			return;
		}
		if (!this.checkSchemaVersion(document['schemaVersion'])) {
			return;
		}
		this.checkInstructions(document['instructions']);
		this.checkModel('model', document['model']);
		this.checkModel('fallbackModel', document['fallbackModel']);
		this.checkOptionalEnum('preset', document['preset'], AgentTemperaturePreset);
		this.checkResponseLanguage(document['responseLanguage']);
		this.checkLimits(document['limits']);
		this.checkTools(document['tools']);
		this.checkKeyList('knowledgeBaseIds', document['knowledgeBaseIds']);
		this.checkKeyList('skills', document['skills']);
		this.checkKeyList('subAgents', document['subAgents']);
	}

	/** @returns False for a document of a later release, whose members this release cannot judge. */
	private checkSchemaVersion(version: unknown): boolean {
		if (!this.checkPositiveInteger('schemaVersion', version, true)) {
			return true;
		}
		if (Number(version) > AGENT_DOCUMENT_VERSION) {
			this.report('schemaVersion', AgentDocumentProblemCode.UNSUPPORTED_VERSION);
			return false;
		}
		return true;
	}

	private checkInstructions(instructions: unknown): void {
		if (!this.checkText('instructions', instructions)) {
			return;
		}
		const known: string[] = Object.values(AgentInstructionPlaceholder);
		const written = new Set(Array.from(String(instructions).matchAll(PLACEHOLDER), (match) => match[1]));
		for (const placeholder of written) {
			if (!known.includes(placeholder)) {
				this.problems.push({
					path: 'instructions',
					code: AgentDocumentProblemCode.UNKNOWN_PLACEHOLDER,
					value: placeholder
				});
			}
		}
	}

	private checkModel(path: string, model: unknown): void {
		const members = this.optionalMembers(path, model);
		if (!members) {
			return;
		}
		this.checkName(`${path}.providerId`, members['providerId'], AI_AGENT_LIMITS.providerIdLength);
		this.checkName(`${path}.modelId`, members['modelId'], AI_AGENT_LIMITS.modelIdLength);
	}

	private checkResponseLanguage(responseLanguage: unknown): void {
		const members = this.optionalMembers('responseLanguage', responseLanguage);
		if (!members) {
			return;
		}
		const rule = members['rule'];
		if (!this.checkEnum('responseLanguage.rule', rule, AgentResponseLanguageRule)) {
			return;
		}
		const isFixed = rule === AgentResponseLanguageRule.FIXED;
		this.checkTextOnlyWhen(isFixed, 'responseLanguage.language', members['language']);
	}

	private checkLimits(limits: unknown): void {
		const members = this.optionalMembers('limits', limits);
		if (!members) {
			return;
		}
		if (this.checkPositiveInteger('limits.steps', members['steps'], false)) {
			this.checkRange('limits.steps', Number(members['steps']) <= AI_AGENT_LIMITS.maxSteps);
		}
		for (const limit of UNBOUNDED_LIMITS) {
			this.checkPositiveInteger(`limits.${limit}`, members[limit], false);
		}
		this.checkCost(members['cost'], members['currency']);
	}

	/** A cost and its currency are set together: an amount without one cannot be compared with anything. */
	private checkCost(cost: unknown, currency: unknown): void {
		if (cost === undefined && currency === undefined) {
			return;
		}
		if (this.checkText('limits.cost', cost)) {
			const isAmount = COST.test(String(cost));
			this.checkType('limits.cost', isAmount);
			this.checkRange('limits.cost', !isAmount || /[1-9]/.test(String(cost)));
		}
		if (this.checkText('limits.currency', currency)) {
			this.checkType('limits.currency', CURRENCY.test(String(currency)));
		}
	}

	private checkTools(tools: unknown): void {
		if (tools === undefined) {
			return;
		}
		if (!Array.isArray(tools)) {
			this.report('tools', AgentDocumentProblemCode.INVALID_TYPE);
			return;
		}
		const named = new Set<string>();
		tools.forEach((setting, index) => this.checkTool(`tools.${index}`, setting, named));
	}

	private checkTool(path: string, setting: unknown, named: Set<string>): void {
		if (!isMembers(setting)) {
			this.report(path, AgentDocumentProblemCode.INVALID_TYPE);
			return;
		}
		if (this.checkName(`${path}.tool`, setting['tool'], AI_AGENT_LIMITS.toolNameLength)) {
			this.checkUnique(`${path}.tool`, String(setting['tool']), named);
		}
		this.checkEnum(`${path}.mode`, setting['mode'], AgentToolMode);
		this.checkConfirmation(`${path}.confirmation`, setting['confirmation']);
	}

	private checkConfirmation(path: string, confirmation: unknown): void {
		const members = this.optionalMembers(path, confirmation);
		if (!members) {
			return;
		}
		const kind = members['kind'];
		if (this.checkEnum(`${path}.kind`, kind, AgentConfirmationRouteKind)) {
			const isPerson = kind === AgentConfirmationRouteKind.PERSON;
			const isTeam = kind === AgentConfirmationRouteKind.TEAM;
			this.checkTextOnlyWhen(isPerson, `${path}.userId`, members['userId']);
			this.checkTextOnlyWhen(isTeam, `${path}.teamId`, members['teamId']);
		}
		this.checkPositiveInteger(`${path}.expiryHours`, members['expiryHours'], false);
	}

	private checkKeyList(path: string, keys: unknown): void {
		if (keys === undefined) {
			return;
		}
		if (!Array.isArray(keys)) {
			this.report(path, AgentDocumentProblemCode.INVALID_TYPE);
			return;
		}
		const named = new Set<string>();
		keys.forEach((key, index) => {
			if (this.checkName(`${path}.${index}`, key, AI_AGENT_LIMITS.keyLength)) {
				this.checkUnique(`${path}.${index}`, String(key), named);
			}
		});
	}

	private checkUnique(path: string, key: string, named: Set<string>): void {
		if (named.has(key)) {
			this.report(path, AgentDocumentProblemCode.DUPLICATE_KEY);
		}
		named.add(key);
	}

	/** A text that is required in one case and must be left out in every other. */
	private checkTextOnlyWhen(required: boolean, path: string, value: unknown): void {
		if (required) {
			this.checkText(path, value);
			return;
		}
		if (value !== undefined) {
			this.report(path, AgentDocumentProblemCode.CONFLICT);
		}
	}

	/** @returns The members of an optional object, or `undefined` when there is nothing to check in it. */
	private optionalMembers(path: string, value: unknown): DocumentMembers | undefined {
		if (value === undefined) {
			return undefined;
		}
		if (!isMembers(value)) {
			this.report(path, AgentDocumentProblemCode.INVALID_TYPE);
			return undefined;
		}
		return value;
	}

	/** @returns Whether the value is a name or a key the records of a run can store, no longer than its cap. */
	private checkName(path: string, value: unknown, maxLength: number): boolean {
		if (!this.checkText(path, value)) {
			return false;
		}
		const name = String(value);
		if (!this.checkType(path, !name.includes(NUL))) {
			return false;
		}
		// Counted in characters, as a `varchar` column counts them.
		return this.checkRange(path, Array.from(name).length <= maxLength);
	}

	/** @returns Whether the value is a text that says something. */
	private checkText(path: string, value: unknown): boolean {
		if (value === undefined) {
			this.report(path, AgentDocumentProblemCode.REQUIRED);
			return false;
		}
		if (typeof value !== 'string') {
			this.report(path, AgentDocumentProblemCode.INVALID_TYPE);
			return false;
		}
		if (value.trim() === '') {
			this.report(path, AgentDocumentProblemCode.REQUIRED);
			return false;
		}
		return true;
	}

	/** @returns Whether the value is a positive whole number; an absent optional one is not reported. */
	private checkPositiveInteger(path: string, value: unknown, required: boolean): boolean {
		if (value === undefined) {
			if (required) {
				this.report(path, AgentDocumentProblemCode.REQUIRED);
			}
			return false;
		}
		if (!this.checkType(path, Number.isSafeInteger(value))) {
			return false;
		}
		return this.checkRange(path, Number(value) > 0);
	}

	private checkOptionalEnum(path: string, value: unknown, enumeration: object): void {
		if (value !== undefined) {
			this.checkEnum(path, value, enumeration);
		}
	}

	private checkEnum(path: string, value: unknown, enumeration: object): boolean {
		if (value === undefined) {
			this.report(path, AgentDocumentProblemCode.REQUIRED);
			return false;
		}
		const isKnown = Object.values(enumeration).includes(value);
		if (!isKnown) {
			this.report(path, AgentDocumentProblemCode.UNKNOWN_VALUE);
		}
		return isKnown;
	}

	private checkType(path: string, isOfType: boolean): boolean {
		if (!isOfType) {
			this.report(path, AgentDocumentProblemCode.INVALID_TYPE);
		}
		return isOfType;
	}

	private checkRange(path: string, isInRange: boolean): boolean {
		if (!isInRange) {
			this.report(path, AgentDocumentProblemCode.OUT_OF_RANGE);
		}
		return isInRange;
	}

	private report(path: string, code: AgentDocumentProblemCode): void {
		this.problems.push({ path, code });
	}
}

function isMembers(value: unknown): value is DocumentMembers {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
