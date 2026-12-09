import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { ORGANIZATION_STRUCTURE_MIGRATIONS } from './database/organization-structure-migrations';
import { ORGANIZATION_STRUCTURE_FEATURE_CONTRIBUTIONS } from './organization-structure.features';
import { OrganizationStructureModule } from './organization-structure.module';
import { ORGANIZATION_STRUCTURE_PERMISSION_CONTRIBUTIONS } from './organization-structure.permissions';
import { ORGANIZATION_STRUCTURE_SETTING_CONTRIBUTIONS } from './organization-structure.settings';

/**
 * Organization structure: company profiles, the tree of groups and subsidiaries, inherited defaults, records shared
 * across organizations, the setup assistant, data runs and the shareholder register.
 *
 * Every installation loads it with `FEATURE_ORGANIZATION_STRUCTURE` off. The core organization record, its routes
 * and its pages stay as they are: other features reach this plugin only through the ports bound in the
 * installation's composition module, and nothing changes for a tenant until the feature is switched on.
 */
@Plugin({
	imports: [OrganizationStructureModule],
	migrations: ORGANIZATION_STRUCTURE_MIGRATIONS,
	permissions: ORGANIZATION_STRUCTURE_PERMISSION_CONTRIBUTIONS,
	features: ORGANIZATION_STRUCTURE_FEATURE_CONTRIBUTIONS,
	settings: ORGANIZATION_STRUCTURE_SETTING_CONTRIBUTIONS
})
export class OrganizationStructurePlugin {}
