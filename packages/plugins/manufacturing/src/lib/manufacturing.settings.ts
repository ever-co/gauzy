import {
	StructureConsumptionBasis,
	StructureIssueMode,
	StructureMaterialSource,
	StructureRateBasis
} from '@gauzy/contracts';
import { PluginSettingContribution } from '@gauzy/plugin';

/** The setting keys the manufacturing structures read. */
export const ManufacturingSetting = {
	DEFAULT_RATE_BASIS: 'manufacturing.defaultRateBasis',
	DEFAULT_MATERIAL_SOURCE: 'manufacturing.defaultMaterialSource',
	DEFAULT_ISSUE_MODE: 'manufacturing.defaultIssueMode',
	DEFAULT_CONSUMPTION_BASIS: 'manufacturing.defaultConsumptionBasis',
	CHANGE_CONTROL: 'manufacturing.changeControl',
	DAILY_COST_REFRESH: 'manufacturing.dailyCostRefresh',
	STRUCTURE_NUMBERING_SERIES: 'manufacturing.structureNumberingSeries',
	DESIGN_NUMBERING_SERIES: 'manufacturing.designNumberingSeries'
} as const;

/** The settings of one organization for its structures and designs. */
export interface IManufacturingStructureSettings {
	readonly defaultRateBasis: StructureRateBasis;
	readonly defaultMaterialSource: StructureMaterialSource;
	readonly defaultIssueMode: StructureIssueMode;
	readonly defaultConsumptionBasis: StructureConsumptionBasis;
	/** Whether a version, a replacement or a retirement is released only through a change request. */
	readonly changeControl: boolean;
	/** Whether every structure is costed again once a day. */
	readonly dailyCostRefresh: boolean;
	/** The id of a numbering series, or none for the built-in number. */
	readonly structureNumberingSeries: string | null;
	readonly designNumberingSeries: string | null;
}

/** What applies while an organization has saved nothing. */
export const MANUFACTURING_SETTING_DEFAULTS: IManufacturingStructureSettings = {
	defaultRateBasis: StructureRateBasis.VALUATION,
	defaultMaterialSource: StructureMaterialSource.ISSUED_TO_ORDER,
	defaultIssueMode: StructureIssueMode.WORK_ORDER,
	defaultConsumptionBasis: StructureConsumptionBasis.STRUCTURE,
	changeControl: false,
	dailyCostRefresh: false,
	structureNumberingSeries: null,
	designNumberingSeries: null
};

/** The entries the plugin contributes to the platform's setting catalogue, each set per organization. */
export const MANUFACTURING_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	{
		key: ManufacturingSetting.DEFAULT_RATE_BASIS,
		type: 'string',
		default: MANUFACTURING_SETTING_DEFAULTS.defaultRateBasis,
		scope: 'ORGANIZATION',
		description:
			'VALUATION, LAST_PURCHASE or PRICE_LIST: where the component rates of a new bill of materials come from.'
	},
	{
		key: ManufacturingSetting.DEFAULT_MATERIAL_SOURCE,
		type: 'string',
		default: MANUFACTURING_SETTING_DEFAULTS.defaultMaterialSource,
		scope: 'ORGANIZATION',
		description:
			'ISSUED_TO_ORDER, ISSUED_PER_CARD, CONSUME_AT_SOURCE or BACKFLUSH_FROM_WIP: where an operation takes its materials from when neither it nor its bill of materials says.'
	},
	{
		key: ManufacturingSetting.DEFAULT_ISSUE_MODE,
		type: 'string',
		default: MANUFACTURING_SETTING_DEFAULTS.defaultIssueMode,
		scope: 'ORGANIZATION',
		description:
			'WORK_ORDER or OPERATION: whether a new bill of materials issues its materials for the whole work order or per operation card.'
	},
	{
		key: ManufacturingSetting.DEFAULT_CONSUMPTION_BASIS,
		type: 'string',
		default: MANUFACTURING_SETTING_DEFAULTS.defaultConsumptionBasis,
		scope: 'ORGANIZATION',
		description:
			'STRUCTURE or ISSUED: whether a completed work order consumes the quantities of its bill of materials or what was issued.'
	},
	{
		key: ManufacturingSetting.CHANGE_CONTROL,
		type: 'boolean',
		default: MANUFACTURING_SETTING_DEFAULTS.changeControl,
		scope: 'ORGANIZATION',
		description:
			'Whether bills of materials are released, replaced and retired only through an approved change request.'
	},
	{
		key: ManufacturingSetting.DAILY_COST_REFRESH,
		type: 'boolean',
		default: MANUFACTURING_SETTING_DEFAULTS.dailyCostRefresh,
		scope: 'ORGANIZATION',
		description: 'Whether the cost of every bill of materials is refreshed once a day.'
	},
	{
		key: ManufacturingSetting.STRUCTURE_NUMBERING_SERIES,
		type: 'string',
		default: MANUFACTURING_SETTING_DEFAULTS.structureNumberingSeries,
		scope: 'ORGANIZATION',
		description:
			'The numbering series of bills of materials. Without one, the number is the item code and the version, for example DESK-01/v2.'
	},
	{
		key: ManufacturingSetting.DESIGN_NUMBERING_SERIES,
		type: 'string',
		default: MANUFACTURING_SETTING_DEFAULTS.designNumberingSeries,
		scope: 'ORGANIZATION',
		description:
			'The numbering series of product designs. Without one, designs take the next number of a platform sequence.'
	}
];
