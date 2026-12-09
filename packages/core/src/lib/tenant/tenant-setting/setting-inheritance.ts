import { UnprocessableEntityException } from '@nestjs/common';
import { ID } from '@gauzy/contracts';

/**
 * The organization tree's layer of the settings store, read by `TenantSettingService.resolve` and checked by
 * `TenantSettingService.saveOrganizationSettings`.
 *
 * Core keeps no tree of organizations: a package that keeps one binds its service to this token, and the store asks
 * it which value an ancestor enforces on an organization and which value the nearest ancestor sets for its
 * descendants. Unbound, an organization inherits nothing: its own value applies, then the tenant's.
 */
export const SETTING_INHERITANCE = Symbol('SETTING_INHERITANCE');

/** The code of a write refused because an ancestor of the organization enforces the setting. */
export const ORG_DEFAULT_ENFORCED = 'ORG_DEFAULT_ENFORCED';

/** An organization of a tenant. */
export interface ISettingOrganization {
	tenantId: ID;
	organizationId: ID;
}

/** A value an ancestor gives an organization. */
export interface IAncestorSettingValue {
	/** The value, as stored. */
	value: string;
	/** The ancestor that sets it. */
	organizationId: ID;
}

/** What the ancestors of an organization give one setting. */
export interface IInheritedSetting {
	/** The setting. */
	name: string;
	/** The value of the highest ancestor that enforces the setting: no level below it applies. */
	enforced?: IAncestorSettingValue;
	/** The value the nearest ancestor sets for its descendants: it applies where the organization sets none. */
	inherited?: IAncestorSettingValue;
}

/** The port a package that keeps a tree of organizations binds to {@link SETTING_INHERITANCE}. */
export interface ISettingInheritance {
	/**
	 * What the ancestors of an organization give settings.
	 *
	 * @param names The settings.
	 * @param organization The organization.
	 * @returns One entry per setting an ancestor gives a value; a setting they give nothing is left out.
	 */
	inheritedSettings(names: string[], organization: ISettingOrganization): Promise<IInheritedSetting[]>;
}

/**
 * Refuses a write of an organization's own value for a setting one of its ancestors enforces.
 *
 * @param inherited What the ancestors of the organization give the settings the write names.
 * @throws UnprocessableEntityException (`ORG_DEFAULT_ENFORCED`) naming the setting and the ancestor.
 */
export function assertNotEnforced(inherited: IInheritedSetting[]): void {
	const setting = inherited.find((entry) => Boolean(entry?.enforced));
	if (!setting) {
		return;
	}
	const ancestorId = setting.enforced.organizationId;
	throw new UnprocessableEntityException({
		message:
			`The setting "${setting.name}" is enforced by the organization ${ancestorId} above this one, so it cannot ` +
			'be set here. Change it on that organization instead.',
		code: ORG_DEFAULT_ENFORCED,
		name: setting.name,
		organizationId: ancestorId
	});
}
