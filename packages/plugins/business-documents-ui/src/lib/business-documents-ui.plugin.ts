import { PermissionsEnum } from '@gauzy/contracts';
import { defineDeclarativePlugin, PluginNavItemInput, PluginUiDefinition } from '@gauzy/plugin-ui';
import {
	BUSINESS_DOCUMENTS_FEATURE,
	BUSINESS_DOCUMENTS_SECTIONS_LOCATION,
	NUMBERING_NAV_ID,
	NUMBERING_SETTINGS_LINK,
	SETTINGS_NAV_SECTION_ID
} from './business-documents-ui.constants';
import { NUMBERING_SETTINGS_ROUTE } from './business-documents-ui.routes';

/** The Settings → Numbering entry: only where the feature is on, for users who may see the number series. */
export const NUMBERING_NAV_ITEM = {
	id: NUMBERING_NAV_ID,
	title: 'Numbering',
	icon: 'fas fa-hashtag',
	link: NUMBERING_SETTINGS_LINK,
	data: {
		translationKey: 'BUSINESS_DOCUMENTS.NUMBERING.MENU',
		featureKey: BUSINESS_DOCUMENTS_FEATURE,
		permissionKeys: [PermissionsEnum.SEQUENCES_VIEW]
	}
} as PluginNavItemInput;

/**
 * Business documents UI plugin (`@gauzy/plugin-business-documents-ui`, spec
 * `docs/specs/features/business-document-engine`): Settings → Numbering, the one page over every number series of the
 * organization. Registered in `apps/gauzy/src/plugin-ui.config.ts`. Its texts are the `BUSINESS_DOCUMENTS` keys of the
 * app-wide translation files.
 */
export const BusinessDocumentsUiPlugin: PluginUiDefinition = defineDeclarativePlugin('business-documents', {
	version: '0.1.0',
	location: BUSINESS_DOCUMENTS_SECTIONS_LOCATION,
	routes: [NUMBERING_SETTINGS_ROUTE],
	navMenu: [{ type: 'section', sectionId: SETTINGS_NAV_SECTION_ID, items: [NUMBERING_NAV_ITEM] }],
	featureKey: BUSINESS_DOCUMENTS_FEATURE,
	permissionKeys: [PermissionsEnum.SEQUENCES_VIEW]
});
