import { ModuleMetadata, Type } from '@nestjs/common';
import { ExtensionConfigurationOptions, ApplicationPluginConfigurationFn } from '@gauzy/common';
import {
	PluginAiContributions,
	PluginConnectorContribution,
	PluginDataExchangeContributions,
	PluginEventTypeContribution,
	PluginFeatureContribution,
	PluginInboundHandlerContribution,
	PluginPermissionContribution,
	PluginReportContributions,
	PluginSettingContribution
} from './plugin-contributions';

/**
 * Metadata definition for a plugin in NestJS.
 */
export interface PluginMetadata extends ModuleMetadata {
	/**
	 * Definition of extensions provided by the plugin.
	 */
	extensions?: ExtensionConfigurationOptions;

	/**
	 * List of entities injected by the plugin.
	 */
	entities?: Array<Type<any>> | (() => Array<Type<any>>);

	/**
	 * List of subscribers injected by the plugin.
	 */
	subscribers?: Array<Type<any>> | (() => Array<Type<any>>);

	/**
	 * Returns a configuration callback function for the plugin.
	 */
	configuration?: ApplicationPluginConfigurationFn;

	/**
	 * Database migrations owned by the plugin.
	 *
	 * A plugin ships the migrations for the tables it owns. The platform merges every declared
	 * migration into the connection's migration list before the connection is created, so ordering
	 * follows each migration's own timestamp rather than the order plugins are listed in.
	 */
	migrations?: Array<Type<any>> | (() => Array<Type<any>>);

	/**
	 * Permissions the plugin contributes to the platform role model.
	 */
	permissions?: Array<PluginPermissionContribution> | (() => Array<PluginPermissionContribution>);

	/**
	 * Feature flags the plugin contributes.
	 */
	features?: Array<PluginFeatureContribution> | (() => Array<PluginFeatureContribution>);

	/**
	 * Settings the plugin reads.
	 */
	settings?: Array<PluginSettingContribution> | (() => Array<PluginSettingContribution>);

	/**
	 * Datasets, report definitions and dashboard templates the plugin declares to the report builder.
	 */
	reports?: PluginReportContributions | (() => PluginReportContributions);

	/**
	 * Assistant purposes, agent templates and skills the plugin declares to the agents layer.
	 */
	ai?: PluginAiContributions | (() => PluginAiContributions);

	/**
	 * Import profiles, migration toolkits and merge participants the plugin declares to the data
	 * exchange layer.
	 */
	dataExchange?: PluginDataExchangeContributions | (() => PluginDataExchangeContributions);

	/**
	 * Manifests of the connectors the plugin ships, listed by the connector catalogue.
	 */
	connectors?: Array<PluginConnectorContribution> | (() => Array<PluginConnectorContribution>);

	/**
	 * Events the plugin publishes, listed by the event catalogue.
	 */
	eventTypes?: Array<PluginEventTypeContribution> | (() => Array<PluginEventTypeContribution>);

	/**
	 * Handlers inbound endpoints can run that the plugin declares.
	 */
	inboundHandlers?: Array<PluginInboundHandlerContribution> | (() => Array<PluginInboundHandlerContribution>);

	/**
	 * Plugins that must be loaded before this one.
	 *
	 * Declaring a dependency makes the load order deterministic and lets the platform refuse an
	 * installation where a required plugin is missing instead of failing at request time.
	 *
	 * A prerequisite may be named by its class or by its package name. The class form gets checked
	 * by the compiler; the package form lets a plugin declare what it must load after without
	 * importing that package, which is the only way to express a prerequisite on a package that is
	 * not independently importable. Both are resolved by the loader.
	 */
	dependsOn?: Array<Type<any> | string>;
}

/**
 * Interface for plugins with a bootstrap lifecycle method.
 */
export interface IOnPluginBootstrap {
	/**
	 * Called when the plugin is being initialized.
	 * @returns A void or a Promise representing the completion of the operation.
	 */
	onPluginBootstrap(): void | Promise<void>;
}

/**
 * Interface for plugins with a destroy lifecycle method.
 */
export interface IOnPluginDestroy {
	/**
	 * Called when the plugin is being destroyed.
	 * @returns A void or a Promise representing the completion of the operation.
	 */
	onPluginDestroy(): void | Promise<void>;
}

/**
 * Interface for plugins supporting various seed operations.
 */
export interface IOnPluginSeedable {
	/**
	 * Invoked when seeding basic plugin data.
	 * @returns A void or a Promise representing the completion of the operation.
	 */
	onPluginBasicSeed?(): void | Promise<void>;

	/**
	 * Invoked when seeding default plugin data.
	 * @returns A void or a Promise representing the completion of the operation.
	 */
	onPluginDefaultSeed?(): void | Promise<void>;

	/**
	 * Invoked when seeding random plugin data.
	 * @returns A void or a Promise representing the completion of the operation.
	 */
	onPluginRandomSeed?(): void | Promise<void>;

	/**
	 * Invoked by each seed that rebuilds the platform's report catalogue, right after the rebuild and before the
	 * seeded organizations get their report switches. The rebuild clears the catalogue, the rows plugin migrations
	 * filed into it included, so a plugin that files catalogue rows files them again here, skipping any row that is
	 * present.
	 *
	 * @param dataSource The TypeORM data source the seed writes through; the seed always hands it.
	 * @returns A void or a Promise representing the completion of the operation.
	 */
	onPluginReportCatalogueSeed?(dataSource?: unknown): void | Promise<void>;
}

/**
 * Represents the combined lifecycle methods for a plugin.
 * This type combines interfaces for initializing and destroying a plugin.
 */
export type PluginLifecycleMethods = IOnPluginBootstrap & IOnPluginDestroy & IOnPluginSeedable;
