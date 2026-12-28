import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { AI_AGENTS_FEATURE_CONTRIBUTIONS } from './ai-agents.features';
import { AiAgentsModule } from './ai-agents.module';
import { AI_AGENTS_PERMISSION_CONTRIBUTIONS } from './ai-agents.permissions';
import { AI_AGENTS_SETTING_CONTRIBUTIONS } from './ai-agents.settings';
import { AI_AGENTS_MIGRATIONS } from './database/ai-agents-migrations';

/**
 * AI agents: agents defined in the platform with their own instructions, tools and knowledge, their recorded runs,
 * confirmations, budgets and evaluation, and the runtime other plugins call an agent or an assistant purpose through.
 *
 * Loaded only where `GAUZY_AI_AGENTS_ENABLED` is exactly `true`, and then with `FEATURE_AI_AGENTS` off for every
 * tenant. The in-app assistant, the AI providers and their keys, the MCP server and Documents knowledge stay as they
 * are: nothing changes for a tenant until the feature is switched on.
 */
@Plugin({
	imports: [AiAgentsModule],
	migrations: AI_AGENTS_MIGRATIONS,
	permissions: AI_AGENTS_PERMISSION_CONTRIBUTIONS,
	features: AI_AGENTS_FEATURE_CONTRIBUTIONS,
	settings: AI_AGENTS_SETTING_CONTRIBUTIONS
})
export class AiAgentsPlugin {}

/**
 * The worker's half (`apps/worker/src/plugins.ts`, behind the same switch): the schedules of the plugin, and nothing
 * the API owns, so no migration, permission, feature or setting. The plugin has no schedule yet.
 */
@Plugin({ imports: [] })
export class AiAgentsSchedulePlugin {}
