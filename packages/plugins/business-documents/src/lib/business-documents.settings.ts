import { DocumentPolicyCheck } from '@gauzy/contracts';
import { PluginSettingContribution } from '@gauzy/plugin';
import { IBusinessDocumentsSettings } from './business-documents.types';

/** The setting keys this plugin reads. */
export const BusinessDocumentsSetting = {
	CHANGE_SET_EXPIRY_DAYS: 'businessDocuments.changeSetExpiryDays',
	PRICE_TOLERANCE_ACTION: 'businessDocuments.priceToleranceAction',
	PRICE_TOLERANCE_PERCENT: 'businessDocuments.priceTolerancePercent',
	SERIES_PICK_TYPES: 'businessDocuments.seriesPickTypes',
	TYPE_POLICIES: 'businessDocuments.typePolicies'
} as const;

/**
 * What applies while an organization has saved nothing. Every type policy starts empty, so a type
 * that existed before the engine keeps every rule of its owner and none of the engine's.
 */
export const BUSINESS_DOCUMENTS_SETTING_DEFAULTS: IBusinessDocumentsSettings = {
	changeSetExpiryDays: 7,
	priceToleranceAction: DocumentPolicyCheck.WARN,
	priceTolerancePercent: 0,
	seriesPickTypes: [],
	typePolicies: {}
};

/** The catalogue entries the plugin contributes to the platform setting schema. */
export const BUSINESS_DOCUMENTS_SETTINGS: PluginSettingContribution[] = [
	{
		key: BusinessDocumentsSetting.CHANGE_SET_EXPIRY_DAYS,
		type: 'number',
		default: BUSINESS_DOCUMENTS_SETTING_DEFAULTS.changeSetExpiryDays,
		scope: 'ORGANIZATION',
		description: 'Days a change set to a confirmed document stays open before it expires.'
	},
	{
		key: BusinessDocumentsSetting.PRICE_TOLERANCE_ACTION,
		type: 'string',
		default: BUSINESS_DOCUMENTS_SETTING_DEFAULTS.priceToleranceAction,
		scope: 'ORGANIZATION',
		description:
			'WARN or REFUSE: what happens when a document created from another has a unit price outside the price tolerance.'
	},
	{
		key: BusinessDocumentsSetting.PRICE_TOLERANCE_PERCENT,
		type: 'number',
		default: BUSINESS_DOCUMENTS_SETTING_DEFAULTS.priceTolerancePercent,
		scope: 'ORGANIZATION',
		description: 'How far, in percent, a unit price may differ from the price on the source document.'
	},
	{
		key: BusinessDocumentsSetting.SERIES_PICK_TYPES,
		type: 'string[]',
		default: BUSINESS_DOCUMENTS_SETTING_DEFAULTS.seriesPickTypes,
		scope: 'ORGANIZATION',
		description: 'The document types whose users pick the numbering series on each document.'
	},
	{
		key: BusinessDocumentsSetting.TYPE_POLICIES,
		type: 'json',
		default: BUSINESS_DOCUMENTS_SETTING_DEFAULTS.typePolicies,
		scope: 'ORGANIZATION',
		description:
			'The policy of each document type, by type: change approval, and the rules turned on for the types that existed before business documents.'
	}
];
