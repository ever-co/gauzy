import { DataSource } from 'typeorm';
import * as chalk from 'chalk';
import * as path from 'path';
import { ApplicationPluginConfig } from '@gauzy/common';
import { environment as env, DatabaseTypeEnum } from '@gauzy/config';
import { FeatureEnum, IFeature, IFeatureCreateInput, IFeatureOrganization, ITenant } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';
import { DEFAULT_FEATURES } from './default-features';
import { FeatureOrganization } from './feature-organization.entity';
import { Feature } from './feature.entity';
import { copyAssets, removeGeneratedFiles } from '../core/seeds/utils';
import { getApiPublicPath } from '../core/util';
import { getDeclaredFeatures } from '../plugin-contributions/plugin-declarations';

/**
 * Creates default feature toggles and their hierarchical relationships.
 *
 * This function initializes the default features for a given tenant by cleaning up
 * existing features, creating parent and child features, and saving them in the database.
 *
 * The cleanup is a **delete**, not a reconcile: every `feature` and `feature_organization` row is
 * removed first and only what `DEFAULT_FEATURES` lists is written back. This runs when the database
 * has no users — a fresh installation — so a catalogue code missing from `DEFAULT_FEATURES` is not
 * merely left unseeded, it is removed along with the row the seed migration wrote, leaving the guard
 * to resolve the flag as disabled with no row for an administrator to switch on. `DEFAULT_FEATURES`
 * therefore carries the whole catalogue: the platform's own codes, and the commerce catalogue it
 * derives from `commerce-feature-catalogue.ts`. The features the configured plugins declare are written
 * after it (`declaredFeatureRows`), each enabled as its `defaultEnabled` says: the delete removed the rows
 * their own migrations wrote too.
 *
 * @param {DataSource} dataSource - The database connection or ORM data source.
 * @param {Partial<ApplicationPluginConfig>} config - Application configuration for features.
 * @param {ITenant} tenant - The tenant for which the features will be created.
 * @returns {Promise<IFeature[]>} - A promise resolving to a list of created features.
 */
export const createDefaultFeatureToggle = async (
	dataSource: DataSource,
	config: Partial<ApplicationPluginConfig>,
	tenant: ITenant
): Promise<IFeature[]> => {
	// Clean up existing features
	await cleanFeature(dataSource, config);

	for (const item of DEFAULT_FEATURES) {
		// Create the parent feature
		const feature: IFeature = await createFeature(item, tenant, config);
		const parent = await dataSource.manager.save(feature);

		// Process and save child features, if any
		if (item.children?.length > 0) {
			const featureChildren: IFeature[] = await Promise.all(
				item.children.map(async (child) => {
					const childFeature: IFeature = await createFeature(child, tenant, config);
					childFeature.parent = parent;
					return childFeature;
				})
			);
			await dataSource.manager.save(featureChildren);
		}
	}

	for (const item of declaredFeatureRows(DEFAULT_FEATURES)) {
		await dataSource.manager.save(await createFeature(item, tenant, config));
	}

	// Retrieve and return all created features
	return await dataSource.getRepository(Feature).find();
};

/**
 * The catalogue rows of the features the configured plugins declare, leaving out a code the platform's
 * own catalogue has. A declared feature is enabled for the new tenant only when it says so
 * (`defaultEnabled`); otherwise it gets its row, off, for an administrator to turn on.
 *
 * @param platform The platform's own catalogue rows.
 * @param declared The plugins' declarations; those of the configured plugins by default.
 * @returns One row per declared code, in declaration order.
 */
export function declaredFeatureRows(
	platform: ReadonlyArray<Pick<IFeature, 'code' | 'children'>>,
	declared: PluginFeatureContribution[] = getDeclaredFeatures()
): IFeatureCreateInput[] {
	const seeded = new Set<string>(platform.flatMap((item) => [item.code, ...(item.children ?? []).map(({ code }) => code)]));
	const rows: IFeatureCreateInput[] = [];
	for (const contribution of declared) {
		if (!contribution?.code || seeded.has(contribution.code)) {
			continue;
		}
		seeded.add(contribution.code);
		rows.push({
			name: contribution.name,
			code: contribution.code as FeatureEnum,
			description: contribution.description ?? '',
			image: '',
			link: contribution.link ?? '',
			status: 'info',
			icon: contribution.icon ?? '',
			isEnabled: contribution.defaultEnabled === true
		});
	}
	return rows;
}

/**
 * Creates random feature toggles for multiple tenants.
 *
 * This function assigns random feature toggles to organizations associated with multiple tenants. A feature a
 * configured plugin declares is enabled as its declaration says: the value a loaded row carries is the platform's
 * default, which knows nothing of plugin declarations.
 *
 * @param {DataSource} dataSource - The database connection or ORM data source.
 * @param {ITenant[]} tenants - A list of tenants for which random feature toggles will be created.
 * @param declared The plugins' declarations; those of the configured plugins by default.
 * @returns {Promise<IFeature[]>} - A promise resolving to a list of all features in the database.
 */
export const createRandomFeatureToggle = async (
	dataSource: DataSource,
	tenants: ITenant[],
	declared: PluginFeatureContribution[] = getDeclaredFeatures()
): Promise<IFeature[]> => {
	// Retrieve all features
	const features: IFeature[] = await dataSource.getRepository(Feature).find();
	const featureOrganizations: IFeatureOrganization[] = [];
	const declaredEnabled = new Map<string, boolean>(
		declaredFeatureRows(DEFAULT_FEATURES, declared).map(({ code, isEnabled }) => [code, isEnabled])
	);

	// Assign features to tenants
	for (const feature of features) {
		for (const tenant of tenants) {
			const featureOrganization: IFeatureOrganization = new FeatureOrganization({
				isEnabled: declaredEnabled.get(feature.code) ?? feature.isEnabled,
				tenant,
				feature
			});
			featureOrganizations.push(featureOrganization);
		}
	}

	// Save all feature-organization relationships
	await dataSource.manager.save(featureOrganizations);

	// Return the list of features
	return features;
};

/**
 * Creates a new feature entity for the provided tenant and configuration.
 *
 * This function initializes a feature entity using the given item details, associates it
 * with the tenant, and optionally processes and copies related assets (e.g., images).
 *
 * @param {IFeature} item - The feature details including name, code, description, etc.
 * @param {ITenant} tenant - The tenant to associate with the feature.
 * @param {Partial<ApplicationPluginConfig>} config - Configuration for handling assets.
 * @returns {Promise<IFeature>} - A promise resolving to the created feature entity.
 */
async function createFeature(
	item: IFeature,
	tenant: ITenant,
	config: Partial<ApplicationPluginConfig>
): Promise<IFeature> {
	const { name, code, description, image, link, isEnabled, status, icon } = item;
	const feature: IFeature = new Feature({
		name,
		code,
		description,
		/**
		 * `feature.image` is nullable and a catalogue entry is allowed to ship no artwork: the commerce
		 * codes in `commerce-feature-catalogue.ts` all leave it empty, exactly as the seed migration
		 * writes them. `copyAssets` takes a filename and dereferences it, so it is only called when
		 * there is one — otherwise a null image would throw inside it for every entry that has none.
		 */
		image: image ? copyAssets(image, config, 'features') : undefined,
		link,
		status,
		icon,
		featureOrganizations: [new FeatureOrganization({ isEnabled, tenant })]
	});
	return feature;
}

/**
 * Cleans up the `feature` and `feature_organization` tables and deletes associated images.
 *
 * This function performs a database cleanup for the feature-related tables based on the database type
 * specified in the configuration. It also removes old feature-related images from the designated directory.
 *
 * @param {DataSource} dataSource - The database connection or ORM data source.
 * @param {Partial<ApplicationPluginConfig>} config - Configuration for the application, including database options.
 * @returns {Promise<void>} - Resolves when the cleanup operation is complete.
 */
async function cleanFeature(dataSource: DataSource, config: Partial<ApplicationPluginConfig>): Promise<void> {
	switch (config.dbConnectionOptions.type as DatabaseTypeEnum) {
		case DatabaseTypeEnum.sqlite:
		case DatabaseTypeEnum.betterSqlite3:
			await dataSource.query('DELETE FROM feature');
			await dataSource.query('DELETE FROM feature_organization');
			break;
		case DatabaseTypeEnum.postgres:
			await dataSource.query('TRUNCATE TABLE feature RESTART IDENTITY CASCADE');
			await dataSource.query('TRUNCATE TABLE feature_organization RESTART IDENTITY CASCADE');
			break;
		case DatabaseTypeEnum.mysql:
			// -- disable foreign_key_checks to avoid query failing when there is a foreign key in the table
			await dataSource.query('SET foreign_key_checks = 0;');
			await dataSource.query('DELETE FROM feature;');
			await dataSource.query('DELETE FROM feature_organization;');
			await dataSource.query('SET foreign_key_checks = 1;');
			break;
		default:
			throw Error(`
				cannot clean feature, feature_organization tables due to unsupported database type:
				${config.dbConnectionOptions.type}
			`);
	}

	console.log(chalk.green(`CLEANING UP FEATURE IMAGES...`));

	await new Promise((resolve) => {
		// Determine directories based on environment
		const isElectron = env.isElectron;

		// Default public directory for assets
		const publicDir = getApiPublicPath();

		// Determine the base directory for assets
		const dir = isElectron
			? path.resolve(env.gauzyUserPath, 'public/features')
			: path.resolve(config.assetOptions?.assetPublicPath || publicDir, 'features'); // Custom public directory path from configuration.

		console.log('Feature Cleaner -> dir: ' + dir);

		// delete old generated report image
		// A failed cleanup never stopped the seed (rimraf 3 called the success handler either way); it still does not.
		removeGeneratedFiles(dir)
			.then(
				() => console.log(chalk.green(`CLEANED UP FEATURE IMAGES`)),
				(error) =>
					console.error(chalk.red(`FAILED TO CLEAN FEATURE IMAGES: ${dir}: ${error?.message ?? error}`))
			)
			.then(() => resolve(null));
	});
}
