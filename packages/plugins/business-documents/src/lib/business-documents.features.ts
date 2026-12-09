import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The feature codes this plugin gates its endpoints with.
 *
 * @param code The feature code.
 * @returns The code, as the platform feature enum.
 */
function feature(code: string): FeatureEnum {
	return code as unknown as FeatureEnum;
}

/**
 * The feature flag every route, field, menu entry, job and consumer of the engine is gated by.
 *
 * With it off, every owning feature keeps numbering and changing its documents as it does without
 * the engine, and the engine's routes answer 404.
 */
export const BusinessDocumentsFeatures = {
	BUSINESS_DOCUMENTS: feature('FEATURE_BUSINESS_DOCUMENTS')
} as const;

/**
 * The feature catalogue this plugin contributes. Off by default: loading the plugin changes nothing
 * for any tenant until an administrator switches it on.
 */
export const BUSINESS_DOCUMENTS_FEATURES: PluginFeatureContribution[] = [
	{
		code: 'FEATURE_BUSINESS_DOCUMENTS',
		name: 'Business documents',
		description: 'Numbering series, document flow, change sets, recurrence and bulk runs for business documents.',
		icon: 'file-text-outline',
		link: 'pages/settings/numbering',
		defaultEnabled: false
	}
];
