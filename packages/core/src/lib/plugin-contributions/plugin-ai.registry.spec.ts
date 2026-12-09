jest.mock('@gauzy/config', () => ({ getConfig: jest.fn() }));

import { Logger, Type } from '@nestjs/common';
import { getConfig } from '@gauzy/config';
import { GauzyCorePlugin, registerAgentSkills, registerAgentTemplates, registerAssistantPurposes } from '@gauzy/plugin';
import { PluginAiRegistry } from './plugin-ai.registry';

@GauzyCorePlugin({
	ai: {
		purposes: registerAssistantPurposes([{ key: 'helpdesk.reply-draft' }, { key: 'helpdesk.summary' }]),
		agentTemplates: registerAgentTemplates([{ key: 'helpdesk.responder', version: 2 }]),
		skills: registerAgentSkills([{ key: 'helpdesk.refund-policy' }])
	}
})
class AcmeHelpdeskPlugin {}

@GauzyCorePlugin({
	ai: () => ({
		purposes: registerAssistantPurposes([{ key: 'crm.follow-up' }, { key: 'helpdesk.reply-draft' }]),
		agentTemplates: registerAgentTemplates([
			{ key: 'crm.account-brief', version: 1 },
			{ key: 'crm.lead-scout', version: 0 }
		]),
		skills: registerAgentSkills([{ key: 'helpdesk.refund-policy' }])
	})
})
class AcmeCrmPlugin {}

@GauzyCorePlugin({ features: [{ code: 'FEATURE_ACME_NOTES', name: 'Notes' }] })
class AcmeNotesPlugin {}

function bootWith(...plugins: Type<unknown>[]): PluginAiRegistry {
	(getConfig as jest.Mock).mockReturnValue({ plugins });
	const registry = new PluginAiRegistry();
	registry.onModuleInit();
	return registry;
}

describe('PluginAiRegistry', () => {
	let warn: jest.SpyInstance;

	beforeEach(() => {
		warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('is empty when no loaded plugin declares anything to the agents layer', () => {
		const registry = bootWith(AcmeNotesPlugin);

		expect(registry.purposes()).toEqual([]);
		expect(registry.agentTemplates()).toEqual([]);
		expect(registry.skills()).toEqual([]);
		expect(registry.report()).toEqual({ accepted: [], refused: [] });
		expect(warn).not.toHaveBeenCalled();
	});

	it("lists a domain plugin's purpose with no agents plugin loaded", () => {
		const registry = bootWith(AcmeHelpdeskPlugin);

		expect(registry.purpose('helpdesk.reply-draft')).toEqual({ key: 'helpdesk.reply-draft' });
		expect(registry.report().accepted).toContainEqual({
			kind: 'ai.purposes',
			key: 'helpdesk.reply-draft',
			plugin: 'AcmeHelpdeskPlugin'
		});
	});

	it('unions the declarations of every plugin, the function form included', () => {
		const registry = bootWith(AcmeHelpdeskPlugin, AcmeCrmPlugin);

		expect(registry.purposes().map((purpose) => purpose.key)).toEqual([
			'helpdesk.reply-draft',
			'helpdesk.summary',
			'crm.follow-up'
		]);
		expect(registry.agentTemplates().map((template) => template.key)).toEqual([
			'helpdesk.responder',
			'crm.account-brief'
		]);
		expect(registry.skill('helpdesk.refund-policy')).toEqual({ key: 'helpdesk.refund-policy' });
	});

	it('keeps the first declaration of a key and lists the duplicate with the plugin that holds it', () => {
		const registry = bootWith(AcmeHelpdeskPlugin, AcmeCrmPlugin);

		expect(registry.report().refused).toEqual(
			expect.arrayContaining([
				{
					kind: 'ai.purposes',
					key: 'helpdesk.reply-draft',
					plugin: 'AcmeCrmPlugin',
					reason: 'DUPLICATE_KEY',
					heldBy: 'AcmeHelpdeskPlugin'
				},
				{
					kind: 'ai.skills',
					key: 'helpdesk.refund-policy',
					plugin: 'AcmeCrmPlugin',
					reason: 'DUPLICATE_KEY',
					heldBy: 'AcmeHelpdeskPlugin'
				}
			])
		);
	});

	it('answers the shipped version of a template and refuses one without a valid version', () => {
		const registry = bootWith(AcmeHelpdeskPlugin, AcmeCrmPlugin);

		expect(registry.agentTemplate('helpdesk.responder')?.version).toBe(2);
		expect(registry.agentTemplate('crm.lead-scout')).toBeUndefined();
		expect(registry.report().refused).toContainEqual({
			kind: 'ai.agentTemplates',
			key: 'crm.lead-scout',
			plugin: 'AcmeCrmPlugin',
			reason: 'INVALID_VERSION'
		});
		expect(warn).toHaveBeenCalledTimes(3);
	});
});
