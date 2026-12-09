import { MigrationInterface } from 'typeorm';
import { SeedAdvancedAccessFeatures1791000039190 } from './migrations';

/**
 * The plugin's migrations, oldest first; the platform orders them with its own by their timestamps. The set is
 * listed only where the plugin is loaded, so an installation with `GAUZY_ADVANCED_ACCESS_ENABLED` off runs none.
 */
export const ADVANCED_ACCESS_MIGRATIONS: Array<new () => MigrationInterface> = [
	SeedAdvancedAccessFeatures1791000039190
];
