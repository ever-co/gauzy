/**
 * What a plugin declares to the agents layer in code.
 *
 * Assistant purposes, agent templates and skills are named by a stable key, `<domain>.<name>`, so a
 * tenant's purpose settings, an agent cloned from a template and a recorded run keep naming the same
 * declaration across releases. The platform unions what every loaded plugin declares at boot.
 */

/**
 * An assistant purpose: a kind of assistant call a domain plugin makes, such as a reply draft.
 */
export interface IAssistantPurposeDeclaration {
	/** Stable key, `<domain>.<name>`, for example `helpdesk.reply-draft`. */
	readonly key: string;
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
}

/**
 * A skill a plugin ships: a named instruction pack an agent loads only when it needs it.
 */
export interface IAgentSkillDeclaration {
	/** Stable key, `<domain>.<name>`. */
	readonly key: string;
}
