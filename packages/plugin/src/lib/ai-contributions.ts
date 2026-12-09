import type { IAgentSkillDeclaration, IAgentTemplateDeclaration, IAssistantPurposeDeclaration } from '@gauzy/contracts';

/**
 * Typed builders of a plugin's `ai` contribution member.
 *
 * A plugin writes `ai: { purposes: registerAssistantPurposes([...]) }` on its `@GauzyCorePlugin`.
 * The platform reads the lists at boot, refuses an entry whose key another entry already holds and
 * lists every entry, accepted or refused, in the plugin contributions report.
 */

/**
 * @param purposes The assistant purposes the plugin's features call.
 * @returns The `purposes` list of the plugin's `ai` member.
 */
export function registerAssistantPurposes(purposes: IAssistantPurposeDeclaration[]): IAssistantPurposeDeclaration[] {
	return [...purposes];
}

/**
 * @param templates The agent templates the plugin ships.
 * @returns The `agentTemplates` list of the plugin's `ai` member.
 */
export function registerAgentTemplates(templates: IAgentTemplateDeclaration[]): IAgentTemplateDeclaration[] {
	return [...templates];
}

/**
 * @param skills The skills the plugin ships.
 * @returns The `skills` list of the plugin's `ai` member.
 */
export function registerAgentSkills(skills: IAgentSkillDeclaration[]): IAgentSkillDeclaration[] {
	return [...skills];
}
