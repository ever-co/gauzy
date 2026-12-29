import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { MANUFACTURING_MIGRATIONS } from './database/manufacturing-migrations';
import { MANUFACTURING_ENTITIES } from './manufacturing-entities';
import { MANUFACTURING_FEATURE_CONTRIBUTIONS } from './manufacturing.features';
import { ManufacturingModule } from './manufacturing.module';
import { MANUFACTURING_PERMISSION_CONTRIBUTIONS } from './manufacturing.permissions';
import { MANUFACTURING_SETTING_CONTRIBUTIONS } from './manufacturing.settings';

/**
 * Manufacturing: what an item is made of and how it is made, as bills of materials in versions with their components,
 * secondary outputs and operations, beside reusable operations and routings.
 *
 * Loaded on every installation, with `FEATURE_MANUFACTURING` off for every tenant: it adds tables, permissions,
 * settings and a feature to switch on, and changes no existing route, page or record. Its structures are made of
 * catalog items, so it depends on the catalog plugin.
 */
@Plugin({
	imports: [ManufacturingModule],
	entities: MANUFACTURING_ENTITIES,
	migrations: MANUFACTURING_MIGRATIONS,
	permissions: MANUFACTURING_PERMISSION_CONTRIBUTIONS,
	features: MANUFACTURING_FEATURE_CONTRIBUTIONS,
	settings: MANUFACTURING_SETTING_CONTRIBUTIONS,
	dependsOn: ['@gauzy/plugin-catalog']
})
export class ManufacturingPlugin {}
