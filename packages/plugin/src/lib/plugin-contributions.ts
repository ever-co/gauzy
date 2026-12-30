import type {
	IAgentSkillDeclaration,
	IAgentTemplateDeclaration,
	IAssistantPurposeDeclaration,
	IConnectorManifest,
	IDashboardTemplateDeclaration,
	IImportProfileDeclaration,
	IInboundHandlerDeclaration,
	IIntegrationEventTypeDeclaration,
	IMergeParticipantDeclaration,
	IMigrationToolkitDeclaration,
	IReportDatasetDeclaration,
	IReportDefinitionDeclaration
} from '@gauzy/contracts';

/**
 * Contribution contracts a plugin declares through the `@GauzyCorePlugin` decorator.
 *
 * Every contribution is additive: the platform unions what plugins declare with the values it
 * already ships, so a plugin never edits a platform enum to register itself, and an installation
 * that does not load the plugin is never aware of it.
 */

/**
 * A setting a plugin reads at runtime.
 *
 * The declaration is metadata only. Resolution always goes through the platform settings store, so
 * an operator can override any declared default per tenant, per organization or per channel without
 * a code change.
 */
export interface PluginSettingContribution {
	/**
	 * Setting key, dot separated and namespaced by concern rather than by the plugin that reads it,
	 * e.g. `stock.reservationTtlMinutes`.
	 */
	readonly key: string;

	/**
	 * Value kind. Decides how the stored string is decoded and what the operator may enter.
	 */
	readonly type: 'string' | 'number' | 'boolean' | 'json' | 'string[]';

	/**
	 * Value used when neither the tenant, the organization nor the channel has stored one.
	 */
	readonly default?: unknown;

	/**
	 * One-line explanation shown wherever the setting is documented or administered.
	 */
	readonly description?: string;

	/**
	 * Scope the value is resolved at. `TENANT` is the widest and the fallback for the narrower
	 * scopes.
	 */
	readonly scope?: 'TENANT' | 'ORGANIZATION' | 'CHANNEL';

	/**
	 * When true the stored value is never returned to a caller and is masked in exports.
	 */
	readonly secret?: boolean;
}

/**
 * A permission value a plugin grants through the platform role model.
 *
 * The value is unioned into the platform permission catalogue at bootstrap, so a role can be granted
 * it exactly like a built-in permission. The naming convention matches the existing catalogue:
 * resource, underscore, action, both upper case — for example `ORDERS_VIEW`.
 */
export interface PluginPermissionContribution {
	/**
	 * Permission value. Must be upper snake case and must not collide with a built-in value.
	 */
	readonly value: string;

	/**
	 * Human readable label used in the permission catalogue.
	 */
	readonly label: string;

	/**
	 * Catalogue group the permission is listed under.
	 */
	readonly group?: 'GENERAL' | 'ADMINISTRATION';

	/**
	 * One-line explanation of what the permission grants.
	 */
	readonly description?: string;

	/**
	 * Roles that receive the permission when a tenant is provisioned from scratch. A tenant that already exists
	 * gets them from the plugin's grant step, a migration calling the core `grantDefaultRolePermissions`: the
	 * permission reload reads the platform's own defaults only.
	 */
	readonly defaultFor?: string[];
}

/**
 * A feature flag a plugin contributes.
 *
 * A contributed feature is registered in the platform feature catalogue and starts disabled for
 * every existing tenant; it is enabled per tenant through the feature toggle rows exactly like a
 * built-in feature.
 */
export interface PluginFeatureContribution {
	/**
	 * Feature code, upper snake case and prefixed with `FEATURE_`, e.g. `FEATURE_ORDERS`.
	 */
	readonly code: string;

	/**
	 * Human readable name.
	 */
	readonly name: string;

	/**
	 * One-line explanation of what the feature enables.
	 */
	readonly description?: string;

	/**
	 * Icon name used wherever features are listed. Presentation only.
	 */
	readonly icon?: string;

	/**
	 * Link opened when a user selects the feature in a listing. Presentation only.
	 */
	readonly link?: string;

	/**
	 * Whether the feature is enabled for a tenant provisioned from scratch. A contributed feature
	 * defaults to `false` so that loading a plugin never changes an existing installation's
	 * behaviour.
	 */
	readonly defaultEnabled?: boolean;

	/**
	 * Feature codes this one depends on. Declaring a dependency does not enable it; it lets the
	 * platform refuse an inconsistent state instead of failing later.
	 */
	readonly dependsOn?: string[];
}

/**
 * A migration a plugin owns.
 *
 * A plugin ships the migrations for the tables it owns. The platform merges every declared class
 * into the connection's migration list before the connection is created, so ordering is decided by
 * the migration's own timestamp and never by the order plugins happen to be listed in.
 */
export interface PluginMigrationContribution {
	/**
	 * Migration class. The class carries the numeric timestamp that orders it against every other
	 * migration in the installation.
	 */
	readonly migration: any;

	/**
	 * Owning package name, used in diagnostics when two migrations claim the same timestamp.
	 */
	readonly owner?: string;
}

/**
 * What a plugin declares to the report builder: the datasets it serves and the definitions and
 * dashboard templates it ships.
 *
 * The declarations are data. The platform unions them at boot whether or not the report builder is
 * loaded, so a plugin declares its reports without importing the report builder, and an
 * installation without it lists them and does nothing else with them.
 */
export interface PluginReportContributions {
	readonly datasets?: IReportDatasetDeclaration[];
	readonly definitions?: IReportDefinitionDeclaration[];
	readonly dashboardTemplates?: IDashboardTemplateDeclaration[];
}

/**
 * What a plugin declares to the agents layer: the assistant purposes its features call and the
 * agent templates and skills it ships.
 *
 * The declarations are data. The platform unions them at boot whether or not the agents plugin is
 * loaded, so a domain plugin declares its purposes without importing the agents plugin, and an
 * installation without it lists them and does nothing else with them.
 */
export interface PluginAiContributions {
	readonly purposes?: IAssistantPurposeDeclaration[];
	readonly agentTemplates?: IAgentTemplateDeclaration[];
	readonly skills?: IAgentSkillDeclaration[];
}

/**
 * What a plugin declares to the data exchange layer: the import profiles and migration toolkits it
 * ships and the merge participants that repoint its own tables.
 *
 * The declarations are data. The platform unions them at boot whether or not the data exchange
 * plugin is loaded, so a plugin declares its profiles without importing the data exchange plugin,
 * and an installation without it lists them and does nothing else with them.
 */
export interface PluginDataExchangeContributions {
	readonly importProfiles?: IImportProfileDeclaration[];
	readonly migrationToolkits?: IMigrationToolkitDeclaration[];
	readonly mergeParticipants?: IMergeParticipantDeclaration[];
}

/**
 * The manifest of a connector a plugin ships, keyed by the `provider` of its integration row.
 *
 * The declarations are data, unioned at boot whether or not the integration hub is loaded: the
 * connector catalogue lists them, and an installation without the hub does nothing else with them.
 */
export type PluginConnectorContribution = IConnectorManifest;

/**
 * An event a plugin publishes, keyed by its name, for the event catalogue.
 */
export type PluginEventTypeContribution = IIntegrationEventTypeDeclaration;

/**
 * A handler inbound endpoints can run, keyed by the handler key an endpoint stores.
 */
export type PluginInboundHandlerContribution = IInboundHandlerDeclaration;

/**
 * Everything a plugin may contribute beyond its entities, subscribers and resolvers.
 */
export interface PluginContributions {
	readonly migrations?: PluginMigrationContribution[];
	readonly permissions?: PluginPermissionContribution[];
	readonly features?: PluginFeatureContribution[];
	readonly settings?: PluginSettingContribution[];
	readonly reports?: PluginReportContributions;
	readonly ai?: PluginAiContributions;
	readonly dataExchange?: PluginDataExchangeContributions;
	readonly connectors?: PluginConnectorContribution[];
	readonly eventTypes?: PluginEventTypeContribution[];
	readonly inboundHandlers?: PluginInboundHandlerContribution[];
}

/**
 * A contribution member as one plugin declared it.
 */
export interface PluginDeclaredContribution<T> {
	/**
	 * Class name of the declaring plugin. A registry that refuses a key two plugins declare names
	 * both of them with it.
	 */
	readonly plugin: string;

	/**
	 * The member as the plugin declared it.
	 */
	readonly contribution: T;
}

/**
 * A resolved migration, carrying the timestamp the platform ordered it by.
 */
export interface RegisteredMigration {
	readonly migration: any;
	readonly timestamp: number;
	readonly name: string;
	readonly owner: string;
}

/**
 * Extracts the numeric timestamp a migration class carries.
 *
 * The platform numbers migrations by prefixing the class name with the creation time, so the
 * timestamp is recovered from the class name and cross-checked against the `name` property the
 * class declares.
 *
 * @param migration The migration class or instance to inspect.
 * @returns The timestamp, or `null` when the class does not follow the convention.
 */
export function readMigrationTimestamp(migration: any): number | null {
	if (!migration) {
		return null;
	}

	const candidates: string[] = [];

	if (typeof migration === 'function' && typeof migration.name === 'string') {
		candidates.push(migration.name);
	}

	const declaredName = (migration as any)?.name;
	if (typeof declaredName === 'string') {
		candidates.push(declaredName);
	}

	for (const candidate of candidates) {
		const match = /(\d{10,})/.exec(candidate);
		if (match) {
			return Number(match[1]);
		}
	}

	return null;
}
