import { MigrationInterface } from 'typeorm';
import { SeedAiAgentsFeature1791000081190 } from './migrations';

/**
 * The plugin's migrations, oldest first; the platform orders them with its own by their timestamps. The set is listed
 * only where the plugin is loaded, so an installation with `GAUZY_AI_AGENTS_ENABLED` off runs none.
 */
export const AI_AGENTS_MIGRATIONS: Array<new () => MigrationInterface> = [SeedAiAgentsFeature1791000081190];
