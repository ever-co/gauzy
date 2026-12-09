import { FindOptionsWhere, IsNull } from 'typeorm';
import { ID } from '@gauzy/contracts';
import { SettingScope } from '../../core/enums/kernel-extension.enums';
import type { TenantSetting } from './tenant-setting.entity';
import { IInheritedSetting, ISettingOrganization } from './setting-inheritance';

/** Where a resolved setting value comes from, from the most binding level to the least. */
export enum SettingSource {
	/** The highest ancestor of the organization that enforces the setting. */
	ENFORCED = 'ENFORCED',
	/** The channel's own row. */
	CHANNEL = 'CHANNEL',
	/** The organization's own row. */
	ORGANIZATION = 'ORGANIZATION',
	/** The value the nearest ancestor of the organization sets for its descendants. */
	INHERITED = 'INHERITED',
	/** The tenant-wide row. */
	TENANT = 'TENANT',
	/** The installation's row, which belongs to no tenant. */
	GLOBAL = 'GLOBAL',
	/** The environment's value the caller passed. */
	ENVIRONMENT = 'ENVIRONMENT',
	/** The default the plugin that declares the setting states. */
	DEFAULT = 'DEFAULT'
}

/** What `TenantSettingService.resolve` resolves settings for. */
export interface ISettingResolveOptions {
	/** The tenant. Without one, only the installation's rows, the environment and the declared defaults are read. */
	tenantId: ID;
	/** The organization, whose own and inherited values apply above the tenant's. */
	organizationId?: ID;
	/** The channel, whose values apply above the organization's. */
	channelId?: ID;
	/** The environment's values, by setting name: below every stored row, above the declared default. */
	envDefaults?: Record<string, string>;
}

/** One resolved setting. */
export interface IResolvedSetting {
	/** The value: of the declared type for a setting a plugin declares, as stored otherwise. */
	value: unknown;
	/** The level the value comes from. */
	source: SettingSource;
	/** The ancestor that sets the value, for `ENFORCED` and `INHERITED`. */
	organizationId?: ID;
}

/** A value found at one level, as stored. */
export interface ISettingLevelValue {
	value: string;
	/** The ancestor that sets it, at the levels an ancestor answers. */
	organizationId?: ID;
}

/** A level that holds values: every source but the declared default. */
export type SettingLevelSource = Exclude<SettingSource, SettingSource.DEFAULT>;

/** A stored value and the level it is found at. */
export interface IStoredSetting extends ISettingLevelValue {
	source: SettingLevelSource;
}

/** The values each level holds, by setting name. */
export type SettingLevels = Record<SettingLevelSource, Map<string, ISettingLevelValue>>;

/** A scope as a setting declaration names it: the values of {@link SettingScope}. */
export type SettingScopeName = `${SettingScope}`;

/** One level and the narrowest scope it sits at. */
interface ISettingLevel {
	source: SettingLevelSource;
	scope: SettingScopeName;
}

/** The levels, from the most binding to the least. */
const SETTING_LEVELS: readonly ISettingLevel[] = [
	{ source: SettingSource.ENFORCED, scope: SettingScope.ORGANIZATION },
	{ source: SettingSource.CHANNEL, scope: SettingScope.CHANNEL },
	{ source: SettingSource.ORGANIZATION, scope: SettingScope.ORGANIZATION },
	{ source: SettingSource.INHERITED, scope: SettingScope.ORGANIZATION },
	{ source: SettingSource.TENANT, scope: SettingScope.TENANT },
	{ source: SettingSource.GLOBAL, scope: SettingScope.TENANT },
	{ source: SettingSource.ENVIRONMENT, scope: SettingScope.TENANT }
];

/** How narrow each scope is. */
const SCOPE_NARROWNESS: Record<SettingScopeName, number> = {
	[SettingScope.TENANT]: 0,
	[SettingScope.ORGANIZATION]: 1,
	[SettingScope.CHANNEL]: 2
};

/** @returns Every level, holding no value. */
export function emptySettingLevels(): SettingLevels {
	return {
		[SettingSource.ENFORCED]: new Map(),
		[SettingSource.CHANNEL]: new Map(),
		[SettingSource.ORGANIZATION]: new Map(),
		[SettingSource.INHERITED]: new Map(),
		[SettingSource.TENANT]: new Map(),
		[SettingSource.GLOBAL]: new Map(),
		[SettingSource.ENVIRONMENT]: new Map()
	};
}

/**
 * The values of one level, from what it stores by setting name. A null value is no value: the next level applies.
 *
 * @param stored The values, by setting name.
 * @returns The values the level holds.
 */
export function settingLevelValues(stored: Record<string, string | null | undefined>): Map<string, ISettingLevelValue> {
	const values = new Map<string, ISettingLevelValue>();
	for (const [name, value] of Object.entries(stored ?? {})) {
		if (value !== undefined && value !== null) {
			values.set(name, { value });
		}
	}
	return values;
}

/**
 * The two levels an ancestor answers, from what the ancestors of an organization give its settings.
 *
 * @param inherited What the ancestors give.
 * @returns The enforced values and the inherited ones.
 */
export function ancestorSettingLevels(
	inherited: IInheritedSetting[]
): Pick<SettingLevels, SettingSource.ENFORCED | SettingSource.INHERITED> {
	const enforced = new Map<string, ISettingLevelValue>();
	const descended = new Map<string, ISettingLevelValue>();
	for (const setting of inherited ?? []) {
		if (setting?.enforced) {
			enforced.set(setting.name, { ...setting.enforced });
		}
		if (setting?.inherited) {
			descended.set(setting.name, { ...setting.inherited });
		}
	}
	return { [SettingSource.ENFORCED]: enforced, [SettingSource.INHERITED]: descended };
}

/**
 * Whether a level may answer a setting declared at a scope: a level narrower than the declared scope does not.
 *
 * @param level The level.
 * @param declaredScope The scope the declaration states; none admits every level.
 */
function levelAnswers(level: ISettingLevel, declaredScope: SettingScopeName | undefined): boolean {
	if (!declaredScope) {
		return true;
	}
	return SCOPE_NARROWNESS[level.scope] <= SCOPE_NARROWNESS[declaredScope];
}

/**
 * The value of a setting at the most binding level that holds one and may answer it.
 *
 * @param name The setting.
 * @param levels The values of each level.
 * @param declaredScope The scope the setting is declared at, if a plugin declares it.
 * @returns The stored value and its level, or `undefined` when no level holds one.
 */
export function pickSettingLevel(
	name: string,
	levels: SettingLevels,
	declaredScope?: SettingScopeName
): IStoredSetting | undefined {
	for (const level of SETTING_LEVELS) {
		const found = levels[level.source].get(name);
		if (found && levelAnswers(level, declaredScope)) {
			return { source: level.source, ...found };
		}
	}
	return undefined;
}

/** @returns The installation's rows: they belong to no tenant. */
export function globalSettingLevel(): FindOptionsWhere<TenantSetting> {
	return { tenantId: IsNull() };
}

/**
 * @param tenantId The tenant.
 * @returns The tenant-wide rows of the tenant: of scope `TENANT`, for no organization.
 */
export function tenantSettingLevel(tenantId: ID): FindOptionsWhere<TenantSetting> {
	return { tenantId, scope: SettingScope.TENANT, organizationId: IsNull() };
}

/**
 * @param organization The organization.
 * @returns The organization's own rows: of scope `ORGANIZATION`, for no channel.
 */
export function organizationSettingLevel({
	tenantId,
	organizationId
}: ISettingOrganization): FindOptionsWhere<TenantSetting> {
	return { tenantId, organizationId, scope: SettingScope.ORGANIZATION, channelId: IsNull() };
}

/**
 * @param tenantId The tenant.
 * @param channelId The channel.
 * @returns The channel's rows.
 */
export function channelSettingLevel(tenantId: ID, channelId: ID): FindOptionsWhere<TenantSetting> {
	return { tenantId, channelId, scope: SettingScope.CHANNEL };
}
