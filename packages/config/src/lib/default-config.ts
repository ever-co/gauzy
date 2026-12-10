import * as dotenv from 'dotenv';
dotenv.config({ quiet: true });

import * as path from 'path';
import { ApplicationPluginConfig } from '@gauzy/common';
import { DEFAULT_API_HOST, DEFAULT_API_PORT, DEFAULT_API_BASE_URL, DEFAULT_GRAPHQL_API_PATH } from '@gauzy/constants';
import {} from '@gauzy/contracts';
import { dbTypeOrmConnectionConfig, dbMikroOrmConnectionConfig, dbKnexConnectionConfig } from './database';
import { resolveSecret } from './environments/secret-resolver';
import { runsMigrationsOnBoot } from './migrations-run';

process.cwd();

let assetPath: string;
let assetPublicPath: string;

console.log('Default Config -> __dirname: ' + __dirname);
console.log('Default Config -> process.cwd: ' + process.cwd());

// TODO: maybe better to use process.cwd() instead of __dirname?

// For Docker environment
if (__dirname.startsWith('/srv/gauzy')) {
	// Set paths specific to Docker deployment
	assetPath = '/srv/gauzy/apps/api/src/assets';
	assetPublicPath = '/srv/gauzy/apps/api/public';
} else {
	// Determine if running in production (dist) or development (src)
	const isDist = __dirname.includes(path.join('dist'));
	console.log('Default Config -> isDist: ' + isDist);

	// Adjust the base path based on the environment
	const basePath = isDist
		? path.resolve(process.cwd(), 'dist/apps/api') // For production
		: path.resolve(__dirname, '../../../../apps/api'); // For development

	console.log('Default Config -> basePath: ' + basePath);

	// Set the asset paths relative to basePath
	assetPath = isDist
		? path.join(basePath, 'assets') // In dist, assets are directly under 'assets'
		: path.join(basePath, 'src', 'assets'); // In dev, assets are under 'src/assets'

	// Default public directory for assets
	assetPublicPath = isDist
		? path.resolve(process.cwd(), 'apps/api/public') // Adjusted for dist structure
		: path.resolve(__dirname, '../../../../apps/api/public');
}

console.log('Default Config -> assetPath: ' + assetPath);
console.log('Default Config -> assetPublicPath: ' + assetPublicPath);

/**
 * Application plugin default configuration
 */
export const defaultConfiguration: ApplicationPluginConfig = {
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
		retryAttempts: 5, // Number of retry attempts in case of connection failures
		retryDelay: 1000, // Delay between retry attempts in milliseconds
		...dbKnexConnectionConfig
	},
	plugins: [],
	customFields: {
		Employee: [],
		Organization: [],
		OrganizationProject: [],
		Tag: [],
		Tenant: [],
		User: []
	},
	authOptions: {
		// Same resolver as `environment`, so both surfaces agree on the per-process value, and read
		// lazily for the same reason: the API loads its env files after its imports have run, so an
		// eagerly resolved secret would be decided before `.env.local` exists (GHSA-39j7-x845-4w3c).
		get expressSessionSecret(): string {
			return resolveSecret('EXPRESS_SESSION_SECRET');
		},
		userPasswordBcryptSaltRounds: 12,
		get jwtSecret(): string {
			return resolveSecret('JWT_SECRET');
		}
	},
	assetOptions: {
		assetPath: assetPath,
		assetPublicPath: assetPublicPath
	}
};
