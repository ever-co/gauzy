import * as chalk from 'chalk';
import { GauzyCorePlugin as Plugin, IOnPluginBootstrap, IOnPluginDestroy } from '@gauzy/plugin';
import { ADMIN_CONSOLE_FEATURE_CONTRIBUTIONS } from './admin-console.features';
import { ADMIN_CONSOLE_ENTITIES, AdminConsoleModule } from './admin-console.module';
import { ADMIN_CONSOLE_PERMISSION_CONTRIBUTIONS } from './admin-console.permissions';
import { ADMIN_CONSOLE_SETTING_CONTRIBUTIONS } from './admin-console.settings';
import { CreateAdminJobsAndErrorsTables1791000029100 } from './database/migrations/1791000029100-CreateAdminJobsAndErrorsTables';
import { SeedAdminConsoleFeature1791000029170 } from './database/migrations/1791000029170-SeedAdminConsoleFeature';
import { SeedAdminJobsRolePermissions1791000029180 } from './database/migrations/1791000029180-SeedAdminJobsRolePermissions';
import { AddAdminJobRunRequestPendingIndex1791000029190 } from './database/migrations/1791000029190-AddAdminJobRunRequestPendingIndex';

/**
 * The administration console: the operator's jobs, workers, errors, health and installation pages, and the tenant
 * administrator's setup, onboarding, navigation, translations, backups and usage choices.
 *
 * Loaded on every installation with its feature off: until a tenant switches `FEATURE_ADMIN_CONSOLE` on, no
 * console route answers it and the console's jobs leave its data alone.
 */
@Plugin({
	imports: [AdminConsoleModule],
	entities: ADMIN_CONSOLE_ENTITIES,
	migrations: [
		CreateAdminJobsAndErrorsTables1791000029100,
		SeedAdminConsoleFeature1791000029170,
		SeedAdminJobsRolePermissions1791000029180,
		AddAdminJobRunRequestPendingIndex1791000029190
	],
	permissions: ADMIN_CONSOLE_PERMISSION_CONTRIBUTIONS,
	features: ADMIN_CONSOLE_FEATURE_CONTRIBUTIONS,
	settings: ADMIN_CONSOLE_SETTING_CONTRIBUTIONS,
	dependsOn: []
})
export class AdminConsolePlugin implements IOnPluginBootstrap, IOnPluginDestroy {
	// We disable by default additional logging for each event to avoid cluttering the logs
	private logEnabled = true;

	/**
	 * Called when the plugin is being initialized.
	 */
	onPluginBootstrap(): void | Promise<void> {
		if (this.logEnabled) {
			console.log(chalk.green(`${AdminConsolePlugin.name} is being bootstrapped...`));
		}
	}

	/**
	 * Called when the plugin is being destroyed.
	 */
	onPluginDestroy(): void | Promise<void> {
		if (this.logEnabled) {
			console.log(chalk.red(`${AdminConsolePlugin.name} is being destroyed...`));
		}
	}
}
