import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { FIXED_ASSETS_MIGRATIONS } from './database/fixed-assets-migrations';
import { FIXED_ASSETS_FEATURE_CONTRIBUTIONS } from './fixed-assets.features';
import { FixedAssetsModule } from './fixed-assets.module';
import { FIXED_ASSETS_PERMISSION_CONTRIBUTIONS } from './fixed-assets.permissions';
import { FIXED_ASSETS_SETTING_CONTRIBUTIONS } from './fixed-assets.settings';

/**
 * Fixed assets: the register, depreciation books and schedules, the documents of an asset's life, maintenance,
 * insurance and physical audits.
 *
 * Every installation loads it with `FEATURE_FIXED_ASSETS` off. The physical item stays the core equipment record, whose
 * routes, pages and lending are not changed, and accounting, stock, invoicing, documents, approvals and field service
 * are reached through optional ports: without them the register still works, and posts nothing.
 */
@Plugin({
	imports: [FixedAssetsModule],
	migrations: FIXED_ASSETS_MIGRATIONS,
	permissions: FIXED_ASSETS_PERMISSION_CONTRIBUTIONS,
	features: FIXED_ASSETS_FEATURE_CONTRIBUTIONS,
	settings: FIXED_ASSETS_SETTING_CONTRIBUTIONS
})
export class FixedAssetsPlugin {}
