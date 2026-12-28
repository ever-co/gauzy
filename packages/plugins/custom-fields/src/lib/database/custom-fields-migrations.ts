import { MigrationInterface } from 'typeorm';
import { SeedCustomFieldsFeatures1791000030190 } from './migrations';

/**
 * The plugin's migrations, oldest first; the platform orders them with its own by their timestamps. The set is
 * listed only where the plugin is loaded, so an installation with `GAUZY_CUSTOM_FIELDS_ENABLED` off runs none.
 */
export const CUSTOM_FIELDS_MIGRATIONS: Array<new () => MigrationInterface> = [SeedCustomFieldsFeatures1791000030190];
