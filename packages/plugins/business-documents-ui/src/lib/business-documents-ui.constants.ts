import { FeatureEnum } from '@gauzy/contracts';

/**
 * The feature every page and menu entry of this plugin needs. It is the code `@gauzy/plugin-business-documents`
 * contributes to the feature catalogue; a plugin's code is no member of `FeatureEnum`, hence the cast.
 */
export const BUSINESS_DOCUMENTS_FEATURE = 'FEATURE_BUSINESS_DOCUMENTS' as unknown as FeatureEnum;

/** The registry location of the plugin's own sections. */
export const BUSINESS_DOCUMENTS_SECTIONS_LOCATION = 'business-documents-sections' as const;

/** Settings → Numbering, relative to `/pages/settings` (`settings-sections`). */
export const NUMBERING_SETTINGS_PATH = 'numbering';

/** Absolute link of the page. */
export const NUMBERING_SETTINGS_LINK = `/pages/settings/${NUMBERING_SETTINGS_PATH}`;

/** The core nav section the entry goes under, and its id. */
export const SETTINGS_NAV_SECTION_ID = 'settings';
export const NUMBERING_NAV_ID = 'settings-numbering';
