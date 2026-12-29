import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { InventoryValuationModule } from './inventory-valuation.module';
import { INVENTORY_VALUATION_ENTITIES } from './inventory-valuation.entities';
import { INVENTORY_VALUATION_FEATURES } from './inventory-valuation.features';
import { INVENTORY_VALUATION_PERMISSIONS } from './inventory-valuation.permissions';
import { INVENTORY_VALUATION_SETTINGS } from './inventory-valuation.settings';
import { INVENTORY_VALUATION_MIGRATIONS } from './database/migrations';

/**
 * Stock valuation: a value layer on every movement of the inventory plugin's stock ledger.
 *
 * It reaches the inventory plugin only through the ports that plugin declares, bound in the installation's
 * composition module, so `dependsOn` names the package rather than importing it. Every installation loads it,
 * and nothing changes for a tenant until `FEATURE_INVENTORY_VALUATION` is switched on.
 */
@Plugin({
	imports: [InventoryValuationModule],
	entities: [...INVENTORY_VALUATION_ENTITIES],
	features: [...INVENTORY_VALUATION_FEATURES],
	permissions: [...INVENTORY_VALUATION_PERMISSIONS],
	settings: [...INVENTORY_VALUATION_SETTINGS],
	migrations: [...INVENTORY_VALUATION_MIGRATIONS],
	dependsOn: ['@gauzy/plugin-inventory']
})
export class InventoryValuationPlugin {}
