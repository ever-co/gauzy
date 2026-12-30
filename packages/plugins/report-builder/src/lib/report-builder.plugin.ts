import { DataSource } from 'typeorm';
import { GauzyCorePlugin as Plugin, IOnPluginBootstrap, IOnPluginDestroy, IOnPluginSeedable } from '@gauzy/plugin';
import { refilePlatformReportCatalogue } from './database/platform-report-catalogue';
import { REPORT_BUILDER_MIGRATIONS } from './database/report-builder-migrations';
import { REPORT_BUILDER_ENTITIES } from './entities';
import { REPORT_BUILDER_FEATURE_CONTRIBUTIONS } from './report-builder.features';
import { ReportBuilderModule } from './report-builder.module';
import { REPORT_BUILDER_PERMISSION_CONTRIBUTIONS } from './report-builder.permissions';
import { REPORT_BUILDER_SETTING_CONTRIBUTIONS } from './report-builder.settings';

/**
 * The report builder: report definitions over the datasets plugins register, report cards on dashboards, background
 * runs, schedules and exports.
 *
 * Gauzy is production: `apps/api/src/plugins.ts` lists the plugin only when `GAUZY_REPORT_BUILDER_ENABLED` is exactly
 * `true` (`isReportBuilderEnabled`), and its routes answer only tenants whose `FEATURE_REPORT_BUILDER` toggle is on.
 * The existing reports, saved reports with their public links and dashboards stay as they are either way.
 */
@Plugin({
	imports: [ReportBuilderModule],
	// Arrays, not factories: the platform resolves a factory for migrations but not for entities.
	entities: [...REPORT_BUILDER_ENTITIES],
	migrations: [...REPORT_BUILDER_MIGRATIONS],
	permissions: REPORT_BUILDER_PERMISSION_CONTRIBUTIONS,
	features: REPORT_BUILDER_FEATURE_CONTRIBUTIONS,
	settings: REPORT_BUILDER_SETTING_CONTRIBUTIONS,
	dependsOn: []
})
export class ReportBuilderPlugin implements IOnPluginBootstrap, IOnPluginDestroy, IOnPluginSeedable {
	onPluginBootstrap(): void {
		console.log('ReportBuilderPlugin is being bootstrapped...');
	}

	onPluginDestroy(): void {
		console.log('ReportBuilderPlugin is being destroyed...');
	}

	/**
	 * A fresh installation is seeded after the migrations ran, and the seed rebuilds the report catalogue from the
	 * platform's own list: the "Platform" category and its reports are filed again, as the plugin's migration filed them.
	 */
	async onPluginReportCatalogueSeed(dataSource: DataSource): Promise<void> {
		await refilePlatformReportCatalogue(dataSource);
	}
}
