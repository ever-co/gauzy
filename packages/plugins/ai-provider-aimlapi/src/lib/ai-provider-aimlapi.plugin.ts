import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { BaseAiProviderPlugin } from '@gauzy/plugin-ai-chat';
import { aimlapiProviderDefinition } from './ai-provider-aimlapi.provider';

/**
 * AiProviderAimlapiPlugin
 *
 * Contributes the AI/ML API provider to the AI chat engine
 * (`@gauzy/plugin-ai-chat`) by registering {@link aimlapiProviderDefinition}
 * with the provider registry on bootstrap (see {@link BaseAiProviderPlugin}).
 */
@Plugin({})
export class AiProviderAimlapiPlugin extends BaseAiProviderPlugin {
	protected readonly definition = aimlapiProviderDefinition;
}
