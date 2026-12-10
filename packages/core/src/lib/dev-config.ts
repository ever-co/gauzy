import { ApplicationPluginConfig } from '@gauzy/common';
import { DEFAULT_API_BASE_URL, DEFAULT_API_HOST, DEFAULT_API_PORT, DEFAULT_GRAPHQL_API_PATH } from '@gauzy/constants';
import {
	dbTypeOrmConnectionConfig,
	dbMikroOrmConnectionConfig,
	dbKnexConnectionConfig,
	runsMigrationsOnBoot
} from '@gauzy/config';

/**
 * Application plugin configuration for development environment.
 */
export const devConfig: ApplicationPluginConfig = {
	apiConfigOptions: {
		host: process.env.API_HOST || DEFAULT_API_HOST,
		port: process.env.API_PORT || DEFAULT_API_PORT,
		baseUrl: process.env.API_BASE_URL || DEFAULT_API_BASE_URL,
		middleware: [],
		graphqlConfigOptions: {
			path: DEFAULT_GRAPHQL_API_PATH,
			playground: true,
			debug: true,
			apolloServerPlugins: []
		}
	},
	dbConnectionOptions: {
		// Reduce connection retries to avoid long startup hangs in dev/local runs
		retryAttempts: 5,
		retryDelay: 1000,
		migrationsTransactionMode: 'each', // Run migrations automatically in each transaction. i.e."all" | "none" | "each"
		migrationsRun: runsMigrationsOnBoot(), // Run the pending migrations at boot, unless DB_SYNCHRONIZE=true or DB_MIGRATIONS_RUN=false
		...dbTypeOrmConnectionConfig
	},
	dbMikroOrmConnectionOptions: {
		...dbMikroOrmConnectionConfig
	},
	dbKnexConnectionOptions: {
		retryAttempts: 5,
		retryDelay: 1000,
		...dbKnexConnectionConfig
	},
	plugins: []
};
