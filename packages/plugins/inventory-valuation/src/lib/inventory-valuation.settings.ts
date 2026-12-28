import { DecimalString, DocumentPolicyCheck, StockValuationKeyScope, StockValuationMethod } from '@gauzy/contracts';
import { PluginSettingContribution } from '@gauzy/plugin';

/** The setting keys this plugin reads. */
export const InventoryValuationSetting = {
	DEFAULT_METHOD: 'inventory-valuation.defaultMethod',
	ALLOW_LAST_IN_FIRST_OUT: 'inventory-valuation.allowLastInFirstOut',
	KEY_SCOPE: 'inventory-valuation.keyScope',
	ALLOW_NEGATIVE_STOCK: 'inventory-valuation.allowNegativeStock',
	REFUSE_BACKDATED_NEGATIVE: 'inventory-valuation.refuseBackdatedNegative',
	PERPETUAL_INVENTORY: 'inventory-valuation.perpetualInventory',
	ITEM_WISE_ACCOUNTS: 'inventory-valuation.itemWiseAccounts',
	COST_FROM_BILL_PRICE: 'inventory-valuation.costFromBillPrice',
	FREEZE_UNTIL: 'inventory-valuation.freezeUntil',
	FREEZE_AFTER_DAYS: 'inventory-valuation.freezeAfterDays',
	RECALCULATION_QUIET_WINDOW: 'inventory-valuation.recalculationQuietWindow',
	INTEGRITY_TOLERANCE: 'inventory-valuation.integrityTolerance',
	CLOSING_AGREEMENT: 'inventory-valuation.closingAgreement'
} as const;

/** The hours recalculations wait in, `HH:mm` in the organization's time zone; `end` before `start` spans midnight. */
export interface IRecalculationQuietWindow {
	start: string;
	end: string;
}

/** The valuation settings of an organization. */
export interface IInventoryValuationSettings {
	defaultMethod: StockValuationMethod;
	allowLastInFirstOut: boolean;
	keyScope: StockValuationKeyScope;
	allowNegativeStock: boolean;
	refuseBackdatedNegative: boolean;
	perpetualInventory: boolean;
	itemWiseAccounts: boolean;
	costFromBillPrice: boolean;
	/** The last frozen date, `YYYY-MM-DD`; null freezes none. */
	freezeUntil: string | null;
	/** Stock dates older than this many days are frozen; 0 freezes none. */
	freezeAfterDays: number;
	recalculationQuietWindow: IRecalculationQuietWindow | null;
	integrityTolerance: DecimalString;
	closingAgreement: DocumentPolicyCheck;
}

/**
 * What applies while an organization has saved nothing. Each one keeps what inventory does without valuation:
 * negative stock is refused, a backdated movement is accepted, no date is frozen and nothing is posted.
 */
export const INVENTORY_VALUATION_SETTING_DEFAULTS: IInventoryValuationSettings = {
	defaultMethod: StockValuationMethod.FIFO,
	allowLastInFirstOut: false,
	keyScope: StockValuationKeyScope.LOCATION,
	allowNegativeStock: false,
	refuseBackdatedNegative: false,
	perpetualInventory: false,
	itemWiseAccounts: false,
	costFromBillPrice: false,
	freezeUntil: null,
	freezeAfterDays: 0,
	recalculationQuietWindow: null,
	integrityTolerance: '0',
	closingAgreement: DocumentPolicyCheck.WARN
};

/** The catalogue entries the plugin contributes to the platform setting schema. */
export const INVENTORY_VALUATION_SETTINGS: PluginSettingContribution[] = [
	{
		key: InventoryValuationSetting.DEFAULT_METHOD,
		type: 'string',
		default: INVENTORY_VALUATION_SETTING_DEFAULTS.defaultMethod,
		scope: 'ORGANIZATION',
		description:
			'FIFO, MOVING_AVERAGE, STANDARD or LIFO: how outgoing stock is costed where no item or item group says otherwise.'
	},
	{
		key: InventoryValuationSetting.ALLOW_LAST_IN_FIRST_OUT,
		type: 'boolean',
		default: INVENTORY_VALUATION_SETTING_DEFAULTS.allowLastInFirstOut,
		scope: 'ORGANIZATION',
		description: 'Whether the last-in-first-out method can be chosen.'
	},
	{
		key: InventoryValuationSetting.KEY_SCOPE,
		type: 'string',
		default: INVENTORY_VALUATION_SETTING_DEFAULTS.keyScope,
		scope: 'ORGANIZATION',
		description:
			'LOCATION or ORGANIZATION: whether an item has one cost per stock location or one across the organization.'
	},
	{
		key: InventoryValuationSetting.ALLOW_NEGATIVE_STOCK,
		type: 'boolean',
		default: INVENTORY_VALUATION_SETTING_DEFAULTS.allowNegativeStock,
		scope: 'ORGANIZATION',
		description: 'Whether stock may go below zero where no item, item group or location says otherwise.'
	},
	{
		key: InventoryValuationSetting.REFUSE_BACKDATED_NEGATIVE,
		type: 'boolean',
		default: INVENTORY_VALUATION_SETTING_DEFAULTS.refuseBackdatedNegative,
		scope: 'ORGANIZATION',
		description:
			'Whether a backdated movement or a cancellation that makes a later balance negative is refused instead of accepted.'
	},
	{
		key: InventoryValuationSetting.PERPETUAL_INVENTORY,
		type: 'boolean',
		default: INVENTORY_VALUATION_SETTING_DEFAULTS.perpetualInventory,
		scope: 'ORGANIZATION',
		description: 'Whether each valued stock document posts a journal to the general ledger.'
	},
	{
		key: InventoryValuationSetting.ITEM_WISE_ACCOUNTS,
		type: 'boolean',
		default: INVENTORY_VALUATION_SETTING_DEFAULTS.itemWiseAccounts,
		scope: 'ORGANIZATION',
		description: 'Whether an item or item group can name its own stock account when its location names none.'
	},
	{
		key: InventoryValuationSetting.COST_FROM_BILL_PRICE,
		type: 'boolean',
		default: INVENTORY_VALUATION_SETTING_DEFAULTS.costFromBillPrice,
		scope: 'ORGANIZATION',
		description:
			'Whether a supplier bill priced differently from its receipt changes the cost of the received stock.'
	},
	{
		key: InventoryValuationSetting.FREEZE_UNTIL,
		type: 'string',
		default: INVENTORY_VALUATION_SETTING_DEFAULTS.freezeUntil,
		scope: 'ORGANIZATION',
		description:
			'The last frozen stock date, as YYYY-MM-DD: a document dated on or before it is refused. No date is frozen when empty.'
	},
	{
		key: InventoryValuationSetting.FREEZE_AFTER_DAYS,
		type: 'number',
		default: INVENTORY_VALUATION_SETTING_DEFAULTS.freezeAfterDays,
		scope: 'ORGANIZATION',
		description: 'Stock dates older than this many days are frozen. 0 freezes none.'
	},
	{
		key: InventoryValuationSetting.RECALCULATION_QUIET_WINDOW,
		type: 'json',
		default: INVENTORY_VALUATION_SETTING_DEFAULTS.recalculationQuietWindow,
		scope: 'ORGANIZATION',
		description:
			'The hours in which recalculations wait, as { "start": "HH:mm", "end": "HH:mm" } in the time zone of the organization. They run at any hour when empty.'
	},
	{
		key: InventoryValuationSetting.INTEGRITY_TOLERANCE,
		type: 'string',
		default: INVENTORY_VALUATION_SETTING_DEFAULTS.integrityTolerance,
		scope: 'ORGANIZATION',
		description:
			'How far two stock values may differ, as a decimal amount in the currency of the organization, before a check reports them.'
	},
	{
		key: InventoryValuationSetting.CLOSING_AGREEMENT,
		type: 'string',
		default: INVENTORY_VALUATION_SETTING_DEFAULTS.closingAgreement,
		scope: 'ORGANIZATION',
		description:
			'WARN or REFUSE: what a stock closing does when stock value and the ledger stock accounts differ beyond the tolerance.'
	}
];
