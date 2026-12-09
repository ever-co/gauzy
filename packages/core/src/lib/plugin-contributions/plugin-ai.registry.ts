import { DynamicModule, Injectable, Logger, Type } from '@nestjs/common';
import type { IAgentSkillDeclaration, IAgentTemplateDeclaration, IAssistantPurposeDeclaration } from '@gauzy/contracts';
import { getAiContributionsFromPlugins } from '@gauzy/plugin';
import {
	IPluginDeclarationReporter,
	PluginDeclarationList,
	PluginDeclarationRegistry,
	checkDeclarationVersion
} from './plugin-declaration-list';

/**
 * Registry of the assistant purposes, agent templates and skills the loaded plugins declare.
 *
 * The registry only unions the declarations; the agents plugin is what runs them. Without the
 * agents plugin loaded the declarations are listed and nothing else reads them, and a domain
 * plugin's purpose then falls back to that plugin's behaviour without an assistant.
 */
@Injectable()
export class PluginAiRegistry extends PluginDeclarationRegistry {
	protected readonly logger = new Logger(PluginAiRegistry.name);
	protected readonly noun = 'agents layer declaration(s)';

	private readonly purposeList = new PluginDeclarationList<IAssistantPurposeDeclaration>('ai.purposes');
	private readonly templateList = new PluginDeclarationList<IAgentTemplateDeclaration>('ai.agentTemplates', [
		checkDeclarationVersion
	]);
	private readonly skillList = new PluginDeclarationList<IAgentSkillDeclaration>('ai.skills');

	/**
	 * @returns Every declared assistant purpose.
	 */
	purposes(): IAssistantPurposeDeclaration[] {
		return this.purposeList.all();
	}

	/**
	 * @returns Every shipped agent template.
	 */
	agentTemplates(): IAgentTemplateDeclaration[] {
		return this.templateList.all();
	}

	/**
	 * @returns Every shipped skill.
	 */
	skills(): IAgentSkillDeclaration[] {
		return this.skillList.all();
	}

	/**
	 * @param key A purpose key.
	 * @returns The purpose, or `undefined` when no plugin declares it.
	 */
	purpose(key: string): IAssistantPurposeDeclaration | undefined {
		return this.purposeList.find(key);
	}

	/**
	 * @param key An agent template key.
	 * @returns The template with its shipped version, or `undefined` when no plugin ships it.
	 */
	agentTemplate(key: string): IAgentTemplateDeclaration | undefined {
		return this.templateList.find(key);
	}

	/**
	 * @param key A skill key.
	 * @returns The skill, or `undefined` when no plugin ships it.
	 */
	skill(key: string): IAgentSkillDeclaration | undefined {
		return this.skillList.find(key);
	}

	protected register(plugins: Array<Type<unknown> | DynamicModule>): void {
		for (const { plugin, contribution } of getAiContributionsFromPlugins(plugins)) {
			this.purposeList.addAll(plugin, contribution.purposes);
			this.templateList.addAll(plugin, contribution.agentTemplates);
			this.skillList.addAll(plugin, contribution.skills);
		}
	}

	protected lists(): ReadonlyArray<IPluginDeclarationReporter> {
		return [this.purposeList, this.templateList, this.skillList];
	}
}
