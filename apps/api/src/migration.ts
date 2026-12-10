// Must stay the first import: it loads .env and .env.local before any other module reads the
// environment (see preload-env.ts).
import './preload-env';
import * as yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import {
	createMigration,
	generateMigration,
	revertLastDatabaseMigration,
	runDatabaseMigrations,
	showPendingDatabaseMigrations
} from '@gauzy/core';
import { pluginConfig } from './plugin.config';

/**
 * The migration CLI.
 *
 * From the sources: `yarn migration:run` (ts-node). In a built API and in the Docker image it is compiled
 * beside `main.js`: `node migration.js migration:run` (see `additionalEntryPoints` in project.json). That is
 * the one place a release applies its migrations when the API and the worker boot with
 * `DB_MIGRATIONS_RUN=false`.
 *
 * It reads the same environment as the API: the database settings, the secrets a production build refuses
 * to start without (JWT_SECRET and the like), and the plugin switches (the `*_ENABLED` variables), which
 * decide whose migrations it knows. Run it with the API's environment, and with every switch that any process
 * sharing the database turns on.
 *
 * Exit status: 0 once the command has done its work (`migration:run`: every migration is applied, also when
 * none was pending); 1 on a failure or an unknown command; `migration:pending` ends with 2 when migrations
 * are pending.
 */

/** The exit status of `migration:pending` when the database lacks migrations this build knows. */
const PENDING_MIGRATIONS_EXIT_CODE = 2;

// yargs 18 removed the global singleton: build the parser from this process's arguments.
yargs(hideBin(process.argv))
	.scriptName('migration')
	.command({
		command: 'migration:run',
		describe: 'Runs all pending migrations.',
		handler() {
			return runDatabaseMigrations(pluginConfig);
		}
	})
	.command({
		command: 'migration:pending',
		describe: 'Lists the pending migrations without running any (exit status 2 when there are some).',
		async handler() {
			const pending = await showPendingDatabaseMigrations(pluginConfig);
			if (pending.length > 0) {
				process.exitCode = PENDING_MIGRATIONS_EXIT_CODE;
			}
		}
	})
	.command({
		command: 'migration:revert',
		describe: 'Reverts last migration command.',
		handler() {
			return revertLastDatabaseMigration(pluginConfig);
		}
	})
	.command({
		command: 'migration:generate',
		describe: 'Generates a new migration file with sql needs to be executed to update schema.',
		builder: {
			n: {
				alias: 'name',
				describe: 'Name of the migration class.',
				type: 'string',
				require: true
			},
			d: {
				alias: 'dir',
				describe: 'Directory where migration should be created.'
			}
		},
		handler(argv) {
			const name = argv['name'] as string;
			return generateMigration(pluginConfig, { name });
		}
	})
	.command({
		command: 'migration:create',
		describe: 'Create a new blank migration file to be executed to create/update schema.',
		builder: {
			n: {
				alias: 'name',
				describe: 'Name of the migration class.',
				type: 'string',
				require: true
			},
			d: {
				alias: 'dir',
				describe: 'Directory where migration should be created.'
			}
		},
		handler(argv) {
			const name = argv['name'] as string;
			return createMigration(pluginConfig, { name });
		}
	})
	// No command, or one this CLI does not know, is an error: a deploy step with a typo must not pass.
	.demandCommand(1, 'Name a command, for example: migration:run')
	.strict()
	.parseAsync()
	.then(
		// End the process here: analytics and error-reporting clients built with the plugin config keep
		// timers and sockets open, and a migration run must end when its work is done.
		() => process.exit(process.exitCode ?? 0),
		(error) => {
			console.error(error);
			process.exit(1);
		}
	);
