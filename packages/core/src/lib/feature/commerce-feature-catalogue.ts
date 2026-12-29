/**
 * The commerce feature catalogue: one definition, read by both seed paths.
 *
 * A feature flag reaches a tenant through one of exactly two paths, and before this module existed
 * each path carried its own hand-written copy of the same list:
 *
 * 1. **An existing installation** is converged by `1791000000510-SeedCoreFeatures`, which writes a
 *    catalogue row per code and an enabled toggle row per default-on code.
 * 2. **A fresh installation** is provisioned by `createDefaultFeatureToggle` in `feature.seed.ts`,
 *    which *deletes* the `feature` and `feature_organization` rows and recreates only what
 *    `DEFAULT_FEATURES` lists — so anything missing from that list is not merely absent, it is wiped.
 *
 * Two copies of one catalogue drift the moment either is edited, and the second path's failure mode
 * is silent: a code the migration seeds and the seed does not is deleted again on the fresh install,
 * the guard resolves it as disabled, and an administrator has no row to switch on. This module is the
 * one definition; `default-features.ts` derives the fresh-install entries from it and the migration
 * imports it, so the metadata and the default status of every code below are stated once.
 *
 * Three properties are deliberate:
 *
 * - **`code` is a string, not a `FeatureEnum` member.** The compiled enum belongs to the platform and
 *   a package does not edit it to register itself. `feature.code` is a `varchar` holding this text,
 *   the packages declare these codes as text, and the guard compares text — so this is the value, not
 *   a cast of one.
 * - **`defaultEnabled` is the appendix B §4 default**: `true` for a code marked *on* (it gets a
 *   catalogue row **and** an enabled toggle row on both paths), `false` for a code marked *off* (it
 *   gets its catalogue row so an administrator can turn it on deliberately, and no *enabled* toggle —
 *   the migration writes no toggle row at all, and the fresh-install seed writes the toggle row
 *   `isEnabled: false`, which the guard resolves identically).
 * - **`image` is null for every code introduced here.** `feature.image` is nullable and no commerce
 *   flag ships artwork; the reused pair below is the exception and carries the filename its existing
 *   `DEFAULT_FEATURES` entry already names.
 */

/**
 * One catalogue row.
 *
 * The shape matches a `DEFAULT_FEATURES` entry in `default-features.ts` (`name`, `code`,
 * `description`, `image`, `link`, `status`, `icon`) plus the default status, so a row written by the
 * migration and a row written by the fresh-install seed are the same row as far as every reader is
 * concerned.
 */
export interface IFeatureCatalogueEntry {
	/** Human readable name shown wherever features are listed. */
	name: string;
	/** Feature code. Upper snake case, `FEATURE_` prefixed. */
	code: string;
	/** One line explaining what the flag enables. */
	description: string;
	/** `feature.image` is nullable and no commerce flag ships artwork, so it is left empty. */
	image: string | null;
	/**
	 * Reserved; nothing reads it for a commerce feature yet. `feature.link` is NOT NULL, so every row
	 * carries a value, and the values below name the page each capability is meant to open
	 * (`pages/sales/orders`, `pages/catalog/products`, …) — but none of those routes exists in
	 * `apps/gauzy` today, and no UI code reads `feature.link` (Settings → Features renders the name,
	 * description and toggle only). The values are kept so the intended destination stays recorded;
	 * the first UI that honours `link` must ship the page with it, or point the entry at an existing
	 * route, or every commerce card would navigate to NotFound.
	 */
	link: string;
	/** Presentation only: `info` / `primary` / `success` / `warning`. */
	status: string;
	/** Presentation only. */
	icon: string;
	/** Whether a tenant provisioned from scratch gets an enabled toggle row. */
	defaultEnabled: boolean;
}

/**
 * The module flags: one per capability area.
 *
 * The default-on nine are the ones whose capability is additive to an installation that already
 * holds the underlying tables — an enabled module with no data changes nothing observable. Fulfillment
 * joined them when its routes started reading the code, so a new tenant gets the routes an existing
 * one keeps. The
 * default-off ones are enabled by an explicit business decision (see the appendix's rationale
 * column), so they get a catalogue row and no enabled toggle.
 */
export const MODULE_FEATURES: IFeatureCatalogueEntry[] = [
	{
		name: 'Orders',
		code: 'FEATURE_ORDER',
		description: 'Orders, order lines, order changes, the order timeline and the invoice bridge.',
		image: null,
		link: 'pages/sales/orders',
		status: 'success',
		icon: 'file-text-outline',
		defaultEnabled: true
	},
	{
		name: 'Cart',
		code: 'FEATURE_CART',
		description: 'The cart family and the checkout session that turns a cart into an order.',
		image: null,
		link: 'pages/sales/carts',
		status: 'success',
		icon: 'shopping-cart-outline',
		defaultEnabled: true
	},
	{
		name: 'Catalog',
		code: 'FEATURE_CATALOG',
		description:
			'Product and collection publication, variant facets, relations and the catalog bulk endpoint.',
		image: null,
		link: 'pages/catalog/products',
		status: 'success',
		icon: 'shopping-bag-outline',
		defaultEnabled: true
	},
	{
		name: 'Pricing',
		code: 'FEATURE_PRICING',
		description: 'Price lists, product prices, price preferences, exchange rates and the simulate endpoints.',
		image: null,
		link: 'pages/catalog/price-lists',
		status: 'success',
		icon: 'pricetags-outline',
		defaultEnabled: true
	},
	{
		name: 'Tax',
		code: 'FEATURE_TAX',
		description: 'Tax categories, tax rates and the resolution a document is taxed through.',
		image: null,
		link: 'pages/catalog/tax-rates',
		status: 'success',
		icon: 'file-text-outline',
		defaultEnabled: true
	},
	{
		name: 'Promotions',
		code: 'FEATURE_PROMOTION',
		description: 'Promotions, campaigns, coupons and the discount engine that evaluates them.',
		image: null,
		link: 'pages/marketing/promotions',
		status: 'success',
		icon: 'pricetags-outline',
		defaultEnabled: true
	},
	{
		name: 'Inventory ledger and reservations',
		code: 'FEATURE_INVENTORY',
		description: 'Movements, reservations, transfers, alerts, adjustments, counts and reconciliation.',
		image: null,
		link: 'pages/inventory/stock-levels',
		status: 'success',
		icon: 'cube-outline',
		defaultEnabled: true
	},
	{
		name: 'GraphQL',
		code: 'FEATURE_GRAPHQL',
		description: 'The GraphQL endpoint and its resolvers, under the same guards and permissions as REST.',
		image: null,
		link: 'settings/features',
		status: 'success',
		icon: 'git-network-outline',
		defaultEnabled: true
	},
	{
		name: 'Warehouse management',
		code: 'FEATURE_WAREHOUSE',
		description: 'Zones, bins, pick waves, pick lists, packing and carrier manifests.',
		image: null,
		link: 'pages/inventory/warehouse',
		status: 'info',
		icon: 'cube-outline',
		defaultEnabled: false
	},
	{
		name: 'Stock valuation',
		code: 'FEATURE_INVENTORY_VALUATION',
		description: 'Valuation layers, costing methods, landed cost, stock closing and integrity checks.',
		image: null,
		link: 'pages/inventory/valuation',
		status: 'info',
		icon: 'pricetags-outline',
		defaultEnabled: false
	},
	{
		name: 'Fulfillment',
		code: 'FEATURE_FULFILLMENT',
		description: 'Shipping profiles and options, fulfillments, labels and the packing and manifest flow.',
		image: null,
		link: 'pages/sales/fulfillments',
		status: 'success',
		icon: 'cube-outline',
		defaultEnabled: true
	},
	{
		name: 'Returns, claims and exchanges',
		code: 'FEATURE_RETURNS',
		description: 'The post-purchase flows: returns, claims and exchanges, with their reasons and stock effects.',
		image: null,
		link: 'pages/sales/returns',
		status: 'info',
		icon: 'undo-outline',
		defaultEnabled: false
	},
	{
		name: 'Subscriptions and recurring billing',
		code: 'FEATURE_SUBSCRIPTION',
		description: 'Plans, subscriptions and the billing history; recurring charges are a separate flag.',
		image: null,
		link: 'pages/sales/subscriptions',
		status: 'info',
		icon: 'repeat-outline',
		defaultEnabled: false
	},
	{
		name: 'Purchasing',
		code: 'FEATURE_PURCHASING',
		description: 'Purchase orders, vendor terms and goods receipts.',
		image: null,
		link: 'pages/purchasing/purchase-orders',
		status: 'info',
		icon: 'shopping-cart-outline',
		defaultEnabled: false
	},
	{
		name: 'Entitlements, activations and licence keys',
		code: 'FEATURE_ENTITLEMENT',
		description: 'Entitlements, their activations and the keys issued against them.',
		image: null,
		link: 'pages/sales/entitlements',
		status: 'info',
		icon: 'key-outline',
		defaultEnabled: false
	},
	{
		name: 'Integration hub',
		code: 'FEATURE_INTEGRATION_HUB',
		description: 'Webhook screens, event and API catalogues, inbound endpoints, connected accounts and the call log.',
		image: null,
		link: 'pages/integrations',
		status: 'info',
		icon: 'link-2-outline',
		defaultEnabled: false
	},
	{
		name: 'Manufacturing',
		code: 'FEATURE_MANUFACTURING',
		description: 'Bills of materials, operations, routings and what each item costs to make.',
		image: null,
		link: 'pages/manufacturing/structures',
		status: 'info',
		icon: 'layers-outline',
		defaultEnabled: false
	},
	{
		name: 'Marketplace',
		code: 'FEATURE_MARKETPLACE',
		description: 'Sellers, offerings, commission, payouts and settlements.',
		image: null,
		link: 'pages/marketplace/sellers',
		status: 'info',
		icon: 'storefront-outline',
		defaultEnabled: false
	},
	{
		name: 'Administration console',
		code: 'FEATURE_ADMIN_CONSOLE',
		description:
			'Setup, onboarding, translations and backups for tenants, and jobs, errors and health for the operator.',
		image: null,
		link: 'pages/settings/administration',
		status: 'info',
		icon: 'settings-2-outline',
		defaultEnabled: false
	},
	{
		name: 'Global search',
		code: 'FEATURE_SEARCH',
		description: 'The search, suggest and facet endpoints and the index definitions they read.',
		image: null,
		link: 'pages/search',
		status: 'info',
		icon: 'search-outline',
		defaultEnabled: false
	},
	{
		name: 'Report builder',
		code: 'FEATURE_REPORT_BUILDER',
		description: 'Report definitions over any dataset, report cards on dashboards, schedules and exports.',
		image: null,
		link: 'pages/reports/library',
		status: 'info',
		icon: 'bar-chart-2-outline',
		defaultEnabled: false
	},
	{
		name: 'Business documents',
		code: 'FEATURE_BUSINESS_DOCUMENTS',
		description: 'Numbering series, document flow, change sets, recurrence and bulk runs for business documents.',
		image: null,
		link: 'pages/settings/numbering',
		status: 'info',
		icon: 'file-text-outline',
		defaultEnabled: false
	},
	{
		name: 'Time-off policies',
		code: 'FEATURE_TIME_OFF_POLICIES',
		description: 'Balances with a ledger, policy assignments, accrual, holiday calendars, half days and hours.',
		image: null,
		link: 'pages/time-off/settings',
		status: 'info',
		icon: 'calendar-outline',
		defaultEnabled: false
	},
	{
		name: 'Performance reviews',
		code: 'FEATURE_PERFORMANCE_REVIEWS',
		description:
			'Focus areas, rating criteria and scales, review templates, review cycles, calibration and feedback.',
		image: null,
		link: 'pages/goals',
		status: 'info',
		icon: 'award-outline',
		defaultEnabled: false
	},
	{
		name: 'Organization structure',
		code: 'FEATURE_ORGANIZATION_STRUCTURE',
		description: 'Company profiles, group trees, inherited defaults and records shared across organizations.',
		image: null,
		link: 'pages/organizations/tree',
		status: 'info',
		icon: 'layers-outline',
		defaultEnabled: false
	},
	{
		name: 'HR and employee lifecycle',
		code: 'FEATURE_HR_LIFECYCLE',
		description:
			'HR records, personal data, groups, approvers and skills, dated HR events, onboarding and separation.',
		image: null,
		link: 'pages/hr/dashboard',
		status: 'info',
		icon: 'people-outline',
		defaultEnabled: false
	},
	{
		name: 'Attendance',
		code: 'FEATURE_ATTENDANCE',
		description: 'Check-ins, attendance days, exceptions, remote work, corrections and overtime.',
		image: null,
		link: 'pages/attendance',
		status: 'info',
		icon: 'clock-outline',
		defaultEnabled: false
	},
	{
		name: 'Shifts',
		code: 'FEATURE_SHIFTS',
		description: 'Shift templates and patterns, the roster, open shifts and trades, working-time rules and demand.',
		image: null,
		link: 'pages/shifts/roster',
		status: 'info',
		icon: 'calendar-outline',
		defaultEnabled: false
	},
	{
		name: 'Payroll',
		code: 'FEATURE_PAYROLL',
		description:
			'Pay runs with earnings and deductions per employee, their approval and the totals paid per currency.',
		image: null,
		link: 'pages/payroll/runs',
		status: 'info',
		icon: 'credit-card-outline',
		defaultEnabled: false
	},
	{
		name: 'Fixed assets',
		code: 'FEATURE_FIXED_ASSETS',
		description: 'The asset register, depreciation, movements, repairs, disposals, maintenance and audits.',
		image: null,
		link: 'pages/accounting/assets/register',
		status: 'info',
		icon: 'cube-outline',
		defaultEnabled: false
	},
	{
		name: 'Hubstaff sync runs',
		code: 'FEATURE_HUBSTAFF_SYNC_RUNS',
		description:
			'Hubstaff imports that run in the background, with options per connection, progress, issues and a preview.',
		image: null,
		link: 'pages/integrations/hubstaff',
		status: 'info',
		icon: 'sync-outline',
		defaultEnabled: false
	},
	{
		name: 'Advanced access control',
		code: 'FEATURE_ADVANCED_ACCESS',
		description:
			'Role bundles, access profiles, field rules, sharing, user types, sign-in and key policies and the audit trail.',
		image: null,
		link: 'pages/settings/security',
		status: 'info',
		icon: 'shield-outline',
		defaultEnabled: false
	},
	{
		name: 'Accounting',
		code: 'FEATURE_ACCOUNTING',
		description:
			'Chart of accounts, fiscal calendar, ledger books, analytic dimensions and opening balances of an organization.',
		image: null,
		link: 'pages/accounting',
		status: 'info',
		icon: 'book-open-outline',
		defaultEnabled: false
	}
];

/** The finer-grained flags: one behaviour inside a module, or one capability that reaches outside it. */
export const DETAIL_FEATURES: IFeatureCatalogueEntry[] = [
	{
		name: 'Multi-currency pricing',
		code: 'FEATURE_MULTI_CURRENCY',
		description: 'More than one currency on a channel: exchange-rate use, currency overrides and FX conversion.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'swap-outline',
		defaultEnabled: false
	},
	{
		name: 'Multi-region pricing',
		code: 'FEATURE_MULTI_REGION',
		description: 'More than one region per channel, with region-specific tax and shipping.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'globe-outline',
		defaultEnabled: false
	},
	{
		name: 'Multi-location allocation',
		code: 'FEATURE_MULTI_WAREHOUSE',
		description: 'Allocation split across stock locations, per-location availability and transfers between them.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'cube-outline',
		defaultEnabled: false
	},
	{
		name: 'B2B credit',
		code: 'FEATURE_B2B_CREDIT',
		description: 'Credit limits, settlement terms, period spending limits and the credit check at placement.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'card-outline',
		defaultEnabled: false
	},
	{
		name: 'Order approvals',
		code: 'FEATURE_ORDER_APPROVALS',
		description: 'Routing an order through the approval module before it is placed.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'checkmark-circle-outline',
		defaultEnabled: false
	},
	{
		name: 'Gift cards',
		code: 'FEATURE_GIFT_CARDS',
		description: 'Issuing and redeeming gift cards, and the balance lookup endpoint.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'card-outline',
		defaultEnabled: false
	},
	{
		name: 'Webhooks',
		code: 'FEATURE_WEBHOOKS',
		description: 'Outbound webhook subscriptions and their deliveries.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'flash-outline',
		defaultEnabled: false
	},
	{
		name: 'External search engine',
		code: 'FEATURE_EXTERNAL_SEARCH',
		description: 'Using an external engine instead of the built-in database provider for global search.',
		image: null,
		link: 'pages/search/engine',
		status: 'info',
		icon: 'cloud-upload-outline',
		defaultEnabled: false
	},
	{
		name: 'Serve reads from the search index',
		code: 'FEATURE_SEARCH_INDEX',
		description: 'Routing reads to the search projection rather than to the source tables.',
		image: null,
		link: 'pages/search/index',
		status: 'info',
		icon: 'layers-outline',
		defaultEnabled: false
	},
	{
		name: 'Backorders',
		code: 'FEATURE_BACKORDERS',
		description: 'Allowing an order for more than is on hand, and the backorderable availability response.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'alert-circle-outline',
		defaultEnabled: false
	},
	{
		name: 'Price tiers',
		code: 'FEATURE_PRICE_TIERS',
		description: 'Quantity-band prices and per-contact-group prices.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'layers-outline',
		defaultEnabled: false
	},
	{
		name: 'Bulk API',
		code: 'FEATURE_BULK_API',
		description: 'The batch authoring endpoints.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'layers-outline',
		defaultEnabled: false
	},
	{
		name: 'Data export',
		code: 'FEATURE_DATA_EXPORT',
		description: 'Streaming exports of the catalog and of the order documents.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'download-outline',
		defaultEnabled: false
	},
	{
		name: 'Tax provider',
		code: 'FEATURE_TAX_PROVIDER',
		description: 'Delegating tax calculation to an external engine through configured integration credentials.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'cloud-upload-outline',
		defaultEnabled: false
	},
	{
		name: 'Subscription billing run',
		code: 'FEATURE_SUBSCRIPTION_BILLING',
		description: 'The recurring billing run and the automatic charge path.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'repeat-outline',
		defaultEnabled: false
	},
	{
		// The marketplace declares this code in `marketplace.features.ts` and
		// `FEATURE_SELLER_PAYOUT_SCHEDULER` below depends on it, but it was missing from the catalogue
		// this migration seeds — so the row never existed, and a gate naming it could only answer about
		// a flag no installation has. It is listed here for the same reason every other contributed code
		// is: the seed is what makes a flag switchable, and a flag that cannot be switched is not a
		// staged adoption, it is a capability that is either always on or always off.
		name: 'Marketplace payouts',
		code: 'FEATURE_MARKETPLACE_PAYOUTS',
		description: 'Building, approving and executing a payout through a payment provider.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'credit-card-outline',
		defaultEnabled: false
	},
	{
		name: 'Scheduled seller payouts',
		code: 'FEATURE_SELLER_PAYOUT_SCHEDULER',
		description: 'Automatic payout runs on a seller payout schedule.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'calendar-outline',
		defaultEnabled: false
	},
	{
		name: 'Item master',
		code: 'FEATURE_ITEM_MASTER',
		description: 'Item kinds, brands, inherited defaults, barcodes, attributes and bundles.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'grid-outline',
		defaultEnabled: false
	},
	{
		name: 'Pricing rules',
		code: 'FEATURE_PRICING_RULES',
		description: 'Pricing rules, list chains, price guards and the basket quote on selling and buying documents.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'options-2-outline',
		defaultEnabled: false
	},
	{
		name: 'People self-service in Ever Teams',
		code: 'FEATURE_TEAMS_PEOPLE_SELF_SERVICE',
		description: 'The time, attendance and leave screens employees use in Ever Teams.',
		image: null,
		link: 'settings/features',
		status: 'info',
		icon: 'person-done-outline',
		defaultEnabled: false
	},
	{
		name: 'Record access rules',
		code: 'FEATURE_ACCESS_RECORD_RULES',
		description: 'Rules on which records of a type each audience reads and changes, and user restrictions.',
		image: null,
		link: 'pages/settings/security/record-rules',
		status: 'info',
		icon: 'lock-outline',
		defaultEnabled: false
	},
	{
		name: 'Directory sign-in and provisioning',
		code: 'FEATURE_ACCESS_DIRECTORY',
		description: 'Identity providers of the tenant, directory sync and the provisioning of users from them.',
		image: null,
		link: 'pages/settings/security/identity-providers',
		status: 'info',
		icon: 'people-outline',
		defaultEnabled: false
	},
	{
		name: 'Personal data requests and retention',
		code: 'FEATURE_ACCESS_PRIVACY',
		description: 'Data copy and erasure requests, retention policies, legal holds and data residency.',
		image: null,
		link: 'pages/settings/security/privacy',
		status: 'info',
		icon: 'eye-off-outline',
		defaultEnabled: false
	}
];

/** The 56 codes this programme introduces: the module flags and the finer-grained flags. */
export const COMMERCE_CATALOGUE: IFeatureCatalogueEntry[] = [...MODULE_FEATURES, ...DETAIL_FEATURES];

/** The features a tenant provisioned from scratch gets an **enabled** toggle row for. */
export const DEFAULT_ENABLED_FEATURES: IFeatureCatalogueEntry[] = COMMERCE_CATALOGUE.filter(
	(feature) => feature.defaultEnabled
);

/**
 * Codes this programme reuses rather than introduces.
 *
 * They are inserted **only when absent**, so a deployment whose catalogue already carries them
 * converges on the same rows without the migration touching an administrator's existing toggle. They
 * get no toggle rows at all: a deployment that has the code already has whatever toggle it chose, and
 * one that does not is not the migration's to switch on.
 *
 * Their metadata is deliberately **not** restated here. `DEFAULT_FEATURES` already carries the one
 * definition of each — an entry this change must not alter — so the migration derives the reused rows
 * from `DEFAULT_FEATURES` itself and the two paths cannot disagree about a row neither of them owns.
 */
export const REUSED_FEATURE_CODES: string[] = ['FEATURE_PAYMENT', 'FEATURE_CONTACT'];
