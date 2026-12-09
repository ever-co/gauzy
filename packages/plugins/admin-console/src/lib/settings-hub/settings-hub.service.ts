import { Inject, Injectable } from '@nestjs/common';
import { FeatureEnum, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { FeatureService, mayWriteGlobalSettings, RequestContext, TenantSettingService } from '@gauzy/core';
import { INSTALLATION_PROCESS, IInstallationProcess } from '../installation/installation-process';
import { groupByArea, SettingsHubRegistry, visiblePages } from './settings-hub.registry';
import { ISettingsHubPage, ISettingsHubView, ISettingsHubViewer, SettingsHubAudience } from './settings-hub.types';

function featureCodesOf(pages: readonly ISettingsHubPage[]): string[] {
	const codes = pages.map((page) => page.featureCode).filter((code) => Boolean(code));
	return [...new Set(codes)];
}

function addressesOperator(pages: readonly ISettingsHubPage[]): boolean {
	return pages.some((page) => page.audience === SettingsHubAudience.OPERATOR);
}

/**
 * The settings hub of the signed-in user: every settings page of the core, of the console and of the loaded
 * plugins that the user may open, by area, searchable by name and by the settings a page holds. A page is listed by
 * the rules the settings menu applies (any of its permissions, its feature on for the tenant), the super admin's
 * pages to super admins and the installation's to its operator. Names only: no setting's value is answered.
 */
@Injectable()
export class SettingsHubService {
	constructor(
		private readonly registry: SettingsHubRegistry,
		private readonly features: FeatureService,
		private readonly tenantSettings: TenantSettingService,
		@Inject(INSTALLATION_PROCESS) private readonly installation: IInstallationProcess
	) {}

	/**
	 * @param query The search, matched against page names and the names and descriptions of their settings.
	 * @returns The pages the user may open that match it, by area.
	 */
	async find(query?: string): Promise<ISettingsHubView> {
		const pages = this.registry.pages(this.installation.plugins());
		const viewer = await this.viewerOf(pages);
		const visible = visiblePages(pages, viewer, query);
		return { areas: groupByArea(visible) };
	}

	private async viewerOf(pages: readonly ISettingsHubPage[]): Promise<ISettingsHubViewer> {
		const isSuperAdmin = RequestContext.hasRole(RolesEnum.SUPER_ADMIN);
		const enabledFeatures = await this.enabledFeatures(featureCodesOf(pages));
		const operates = await this.operates(isSuperAdmin, pages);
		return {
			hasAnyPermission: (permissions) => RequestContext.hasAnyPermission(permissions as PermissionsEnum[]),
			isFeatureEnabled: (code) => enabledFeatures.has(code),
			isSuperAdmin,
			operates
		};
	}

	/** The codes that are on for the user's tenant and organization, as the feature guard resolves them. */
	private async enabledFeatures(codes: string[]): Promise<ReadonlySet<string>> {
		const answers = await Promise.all(
			codes.map((code) => this.features.isFeatureEnabled(code as unknown as FeatureEnum))
		);
		return new Set(codes.filter((_code, index) => answers[index]));
	}

	/**
	 * Whether the user operates the installation, by the rule of `InstallationOperatorGuard`; read only when a page
	 * is for the operator.
	 */
	private async operates(isSuperAdmin: boolean, pages: readonly ISettingsHubPage[]): Promise<boolean> {
		const isAsked = isSuperAdmin && addressesOperator(pages);
		if (!isAsked) {
			return false;
		}
		return mayWriteGlobalSettings(RequestContext.currentUserId(), () => this.tenantSettings.countTenants());
	}
}
