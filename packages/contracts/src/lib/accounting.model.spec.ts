import {
	AccountingChartSource,
	AccountingFindingSeverity,
	AccountingProfileState,
	AccountingReadinessCode,
	AccountingSetupStep,
	AnalyticAllocationDriver,
	AnalyticAllocationProposalState,
	AnalyticDimensionDefaultOwner,
	AnalyticDimensionRequirement,
	AnalyticDimensionRuleKind,
	AnalyticDimensionRuleSpecificity,
	AnalyticDimensionSourceKind,
	AnalyticSplitRuleKind,
	AnalyticSplitRuleState,
	CashFlowSection,
	ChartImportFindingCode,
	ChartTemplateOrigin,
	ChartTemplateReviewStatus,
	DimensionViolationReason,
	FiscalPeriodPattern,
	FiscalYearState,
	IAccountingProfile,
	IAccountingReadinessFinding,
	IAnalyticAllocationProposal,
	IAnalyticDimension,
	IAnalyticDimensionDefault,
	IAnalyticDimensionRule,
	IAnalyticDimensionSet,
	IAnalyticDimensionValue,
	IAnalyticSplitRule,
	IChartImportFinding,
	IChartTemplate,
	IDimensionValidationResult,
	IFiscalPeriod,
	IFiscalYear,
	ILedgerAccount,
	ILedgerAccountCategory,
	ILedgerAccountDesignation,
	ILedgerAccountType,
	ILedgerBook,
	IOpeningBalance,
	IOpeningBalanceLine,
	ISeasonalDistribution,
	LedgerAccountClass,
	LedgerAccountKind,
	LedgerAccountTrait,
	LedgerBalanceSide,
	LedgerDesignationRole,
	LedgerExpectedSideAction,
	LedgerMarginTier,
	LedgerPartyRole,
	LedgerPartyType,
	OpeningBalanceState,
	SeasonalDistributionBasis
} from '../index';

/** The scope every record of an organization carries. */
const ACME = { tenantId: 'tenant-1', organizationId: 'organization-1' };

const ASSETS: ILedgerAccount = {
	...ACME,
	id: 'account-assets',
	name: 'Assets',
	class: LedgerAccountClass.ASSET,
	kind: LedgerAccountKind.GROUP,
	isRoot: true,
	path: 'account-assets',
	depth: 0,
	position: 0,
	isRestricted: false,
	version: 1
};

const BANK: ILedgerAccount = {
	...ASSETS,
	id: 'account-bank',
	code: '1100',
	name: 'Bank',
	nameTranslations: { es: 'Banco' },
	kind: LedgerAccountKind.POSTING,
	isRoot: false,
	parentId: 'account-assets',
	parent: ASSETS,
	path: 'account-assets/account-bank',
	depth: 1,
	typeKey: 'bank',
	currency: 'EUR',
	expectedSide: LedgerBalanceSide.DEBIT,
	expectedSideAction: LedgerExpectedSideAction.WARN
};

const DECEMBER: IFiscalPeriod = {
	...ACME,
	id: 'period-12',
	fiscalYearId: 'year-1',
	number: 12,
	name: 'December 2027',
	startDate: '2027-12-01',
	endDate: '2027-12-31',
	isAdjustment: false
};

const COST_CENTER: IAnalyticDimension = {
	...ACME,
	id: 'dimension-1',
	code: 'COST_CENTER',
	name: 'Cost center',
	sourceKind: AnalyticDimensionSourceKind.OWN_TREE,
	position: 0,
	isBalanced: false,
	isBuiltIn: true
};

const WORKSHEET_LINE: IOpeningBalanceLine = {
	...ACME,
	lineNo: 1,
	accountId: 'account-bank',
	debit: '1200.00',
	credit: '0.00',
	currency: 'EUR',
	version: 1
};

describe('accounting contracts: profile and chart', () => {
	it('keeps the accounting state of an organization with the setup progress', () => {
		const untouched: IAccountingProfile = {
			...ACME,
			state: AccountingProfileState.NOT_STARTED,
			setupState: { completedSteps: [] },
			version: 1
		};
		const live: IAccountingProfile = {
			...untouched,
			state: AccountingProfileState.LIVE,
			goLiveDate: '2027-01-01',
			wentLiveAt: new Date('2027-01-04T09:00:00Z'),
			wentLiveByUserId: 'user-1',
			chartTemplateKey: 'general.standard',
			chartTemplateVersion: '1.0.0',
			ledgerCurrency: 'EUR',
			setupState: {
				chartSource: AccountingChartSource.TEMPLATE,
				completedSteps: [AccountingSetupStep.CHART, AccountingSetupStep.FISCAL_YEAR]
			}
		};
		// @ts-expect-error a go-live date is a calendar date, not an instant
		const instant: IAccountingProfile = { ...untouched, goLiveDate: new Date('2027-01-01T00:00:00Z') };

		expect([untouched.state, live.state]).toEqual(['NOT_STARTED', 'LIVE']);
		expect(live.setupState.completedSteps).toEqual(['CHART', 'FISCAL_YEAR']);
		expect(instant.goLiveDate).not.toBe(live.goLiveDate);
	});

	it('says what a readiness finding is about and where to put it right', () => {
		const blocking: IAccountingReadinessFinding = {
			code: AccountingReadinessCode.DESIGNATION_MISSING,
			severity: AccountingFindingSeverity.BLOCKING,
			message: 'No account is designated for retained earnings.',
			details: { role: LedgerDesignationRole.RETAINED_EARNINGS },
			fixLink: '/pages/accounting/settings/designations'
		};
		const advisory: IAccountingReadinessFinding = {
			code: AccountingReadinessCode.ORGANIZATION_CURRENCY_DIFFERS,
			severity: AccountingFindingSeverity.ADVISORY,
			message: 'The books are kept in EUR and the organization uses USD.'
		};

		expect([blocking.details?.['role'], advisory.severity]).toEqual(['RETAINED_EARNINGS', 'ADVISORY']);
	});

	it('places an account in its tree under a class root', () => {
		// @ts-expect-error an account is a group or a posting account
		const ledger: ILedgerAccount = { ...BANK, kind: 'LEDGER' };
		const { class: accountClass, ...withoutClass } = BANK;
		// @ts-expect-error every account has a class
		const classless: ILedgerAccount = withoutClass;

		expect(BANK.parent?.class).toBe(accountClass);
		expect(BANK.path.split('/')).toEqual([ASSETS.id, BANK.id]);
		expect([ledger.kind, classless.name]).toEqual(['LEDGER', 'Bank']);
	});

	it('describes an account type by its classes, traits and party role', () => {
		const receivable: ILedgerAccountType = {
			key: 'receivable',
			name: 'Receivable',
			allowedClasses: [LedgerAccountClass.ASSET],
			traits: [LedgerAccountTrait.CONTROL],
			partyRole: LedgerPartyRole.CUSTOMER
		};

		expect(receivable.traits).toContain('CONTROL');
	});

	it('takes a designation for a role of its own and for one another feature adds', () => {
		const own: ILedgerAccountDesignation = {
			...ACME,
			role: LedgerDesignationRole.DEFAULT_RECEIVABLE,
			accountId: 'account-receivable'
		};
		const contributed: ILedgerAccountDesignation = { ...own, role: 'STOCK_ADJUSTMENT', validFrom: '2027-01-01' };

		expect([own.role, contributed.role]).toEqual(['DEFAULT_RECEIVABLE', 'STOCK_ADJUSTMENT']);
	});

	it('groups accounts of a class for the statements', () => {
		const sales: ILedgerAccountCategory = {
			...ACME,
			name: 'Sales',
			class: LedgerAccountClass.INCOME,
			position: 0,
			marginTier: LedgerMarginTier.DIRECT,
			cashFlowSection: CashFlowSection.OPERATING
		};

		expect([sales.class, sales.marginTier]).toEqual(['INCOME', 'DIRECT']);
	});

	it('carries a chart template as a tree and lists it without the document', () => {
		const listed: IChartTemplate = {
			key: 'general.standard',
			version: '1.0.0',
			name: 'Standard chart',
			languages: ['en', 'de'],
			reviewStatus: ChartTemplateReviewStatus.REVIEWED,
			origin: ChartTemplateOrigin.SHIPPED
		};
		const complete: IChartTemplate = {
			...listed,
			document: {
				accounts: [
					{
						key: 'assets',
						name: 'Assets',
						class: LedgerAccountClass.ASSET,
						kind: LedgerAccountKind.GROUP,
						children: [
							{
								key: 'bank',
								code: '1100',
								name: 'Bank',
								class: LedgerAccountClass.ASSET,
								kind: LedgerAccountKind.POSTING,
								typeKey: 'bank',
								categoryKey: 'liquid-assets'
							}
						]
					}
				],
				categories: [{ key: 'liquid-assets', name: 'Liquid assets', class: LedgerAccountClass.ASSET }],
				designations: [{ role: LedgerDesignationRole.ROUNDING, accountKey: 'rounding' }],
				dimensionRules: [
					{
						dimensionCode: 'COST_CENTER',
						requirement: AnalyticDimensionRequirement.REQUIRED,
						classes: [LedgerAccountClass.EXPENSE]
					}
				]
			}
		};

		expect(listed.document).toBeUndefined();
		expect(complete.document?.accounts[0].children?.map((account) => account.key)).toEqual(['bank']);
	});

	it('points an import finding at a row, or at the whole file', () => {
		const row: IChartImportFinding = {
			code: ChartImportFindingCode.PARENT_NOT_FOUND,
			severity: AccountingFindingSeverity.BLOCKING,
			message: 'The parent account 9999 is not in the file.',
			rowNumber: 7,
			column: 'parentCode'
		};
		const file: IChartImportFinding = {
			code: ChartImportFindingCode.FILE_UNREADABLE,
			severity: AccountingFindingSeverity.BLOCKING,
			message: 'The file could not be read.'
		};

		expect([row.rowNumber, file.rowNumber]).toEqual([7, undefined]);
	});
});

describe('accounting contracts: fiscal calendar and ledger books', () => {
	it('divides a fiscal year into periods with calendar dates', () => {
		const year: IFiscalYear = {
			...ACME,
			id: 'year-1',
			name: '2027',
			startDate: '2027-01-01',
			endDate: '2027-12-31',
			isIrregular: false,
			pattern: FiscalPeriodPattern.MONTHS,
			state: FiscalYearState.OPEN,
			periods: [DECEMBER, { ...DECEMBER, number: 13, startDate: '2027-12-31', isAdjustment: true }],
			version: 1
		};
		const { fiscalYearId, ...withoutYear } = DECEMBER;
		// @ts-expect-error a period belongs to a fiscal year
		const adrift: IFiscalPeriod = withoutYear;

		expect(year.periods?.map((period) => period.number)).toEqual([12, 13]);
		expect([fiscalYearId, adrift.fiscalYearId]).toEqual(['year-1', undefined]);
	});

	it('names a ledger book', () => {
		const primary: ILedgerBook = { ...ACME, code: 'PRIMARY', name: 'Primary book', isPrimary: true };

		expect(primary.isPrimary).toBe(true);
	});
});

describe('accounting contracts: analytic dimensions', () => {
	it('takes the values of a dimension from itself, from records or from tags', () => {
		const project: IAnalyticDimension = {
			...COST_CENTER,
			code: 'PROJECT',
			name: 'Project',
			sourceKind: AnalyticDimensionSourceKind.RECORD,
			sourceType: 'organization_project'
		};
		const region: IAnalyticDimension = {
			...COST_CENTER,
			code: 'REGION',
			name: 'Region',
			sourceKind: AnalyticDimensionSourceKind.TAG_TYPE,
			tagTypeId: 'tag-type-1'
		};
		const berlin: IAnalyticDimensionValue = {
			...ACME,
			id: 'value-1',
			dimensionId: 'dimension-1',
			code: 'BER',
			name: 'Berlin',
			path: 'value-1',
			isGroup: false,
			validFrom: '2027-01-01'
		};

		expect([project.sourceType, region.tagTypeId, berlin.dimensionId]).toEqual([
			'organization_project',
			'tag-type-1',
			COST_CENTER.id
		]);
	});

	it('keeps a dimension set as it was made', () => {
		const set: IAnalyticDimensionSet = {
			...ACME,
			id: 'set-1',
			hash: 'a'.repeat(64),
			valueCount: 1,
			label: 'Berlin',
			values: [{ dimensionId: 'dimension-1', valueId: 'value-1' }]
		};
		const relabel = (target: IAnalyticDimensionSet) => {
			// @ts-expect-error a set never changes, not even its label
			target.label = 'Hamburg';
			return target;
		};

		expect(set.values).toHaveLength(1);
		expect(relabel({ ...set }).label).not.toBe(set.label);
	});

	it('tells a rule that asks for a value from the lists of values', () => {
		const required: IAnalyticDimensionRule = {
			...ACME,
			id: 'rule-1',
			dimensionId: 'dimension-1',
			kind: AnalyticDimensionRuleKind.REQUIREMENT,
			requirement: AnalyticDimensionRequirement.REQUIRED,
			specificity: AnalyticDimensionRuleSpecificity.CLASS
		};
		const allowed: IAnalyticDimensionRule = {
			...ACME,
			id: 'rule-2',
			dimensionId: 'dimension-1',
			kind: AnalyticDimensionRuleKind.ALLOW,
			specificity: AnalyticDimensionRuleSpecificity.ACCOUNT,
			validFrom: '2027-01-01',
			validUntil: '2027-12-31'
		};

		expect(allowed.specificity).toBeGreaterThan(required.specificity);
		expect(allowed.requirement).toBeUndefined();
	});

	it('sets a default value on the organization or on a record of it', () => {
		const organization: IAnalyticDimensionDefault = {
			...ACME,
			dimensionId: 'dimension-1',
			ownerType: AnalyticDimensionDefaultOwner.ORGANIZATION,
			valueId: 'value-1'
		};
		const vendor: IAnalyticDimensionDefault = {
			...organization,
			ownerType: AnalyticDimensionDefaultOwner.VENDOR,
			ownerId: 'vendor-1'
		};

		expect([organization.ownerId, vendor.ownerId]).toEqual([undefined, 'vendor-1']);
	});

	it('answers a refused line with the rule and the values it takes', () => {
		const refused: IDimensionValidationResult = {
			accountId: 'account-travel',
			dimensionSetId: 'set-1',
			date: '2027-02-01',
			isValid: false,
			violations: [
				{
					dimensionId: 'dimension-1',
					reason: DimensionViolationReason.VALUE_NOT_ALLOWED,
					ruleId: 'rule-2',
					valueId: 'value-1',
					acceptableValueIds: ['value-2', 'value-3']
				}
			]
		};
		// @ts-expect-error a result always lists its violations, none for a valid line
		const silent: IDimensionValidationResult = { accountId: 'account-1', date: '2027-02-01', isValid: true };

		expect(refused.violations[0].acceptableValueIds).toHaveLength(2);
		expect(silent.violations).toBeUndefined();
	});

	it('splits by fixed percentages or by a driver, and proposes a journal for the latter', () => {
		const fixed: IAnalyticSplitRule = {
			...ACME,
			id: 'split-1',
			dimensionId: 'dimension-1',
			sourceValueId: 'value-1',
			kind: AnalyticSplitRuleKind.FIXED,
			state: AnalyticSplitRuleState.ACTIVE,
			validFrom: '2027-01-01',
			shares: [
				{ ...ACME, targetValueId: 'value-2', percent: '33.3333' },
				{ ...ACME, targetValueId: 'value-3', percent: '66.6667' }
			],
			version: 1
		};
		const driven: IAnalyticSplitRule = {
			...fixed,
			kind: AnalyticSplitRuleKind.DRIVER,
			driver: AnalyticAllocationDriver.LEDGER_AMOUNTS,
			driverConfig: { accountIds: ['account-sales'] },
			shares: undefined
		};
		const proposal: IAnalyticAllocationProposal = {
			...ACME,
			ruleId: 'split-1',
			fiscalPeriodId: 'period-12',
			state: AnalyticAllocationProposalState.PROPOSED,
			evidence: [{ targetValueId: 'value-2', figure: '160', percent: '100', amount: '900.00' }],
			amount: '900.00'
		};

		expect([fixed.driver, driven.driver, proposal.journalId]).toEqual([undefined, 'LEDGER_AMOUNTS', undefined]);
	});
});

describe('accounting contracts: seasonal distributions and opening balances', () => {
	it('weighs the periods of a year and says where the weights came from', () => {
		const quarters: ISeasonalDistribution = {
			...ACME,
			name: 'Retail',
			pattern: FiscalPeriodPattern.QUARTERS,
			version: 2,
			supersedesId: 'distribution-1',
			origin: {
				basis: SeasonalDistributionBasis.LEDGER_HISTORY,
				fiscalYearId: 'year-1',
				accountIds: ['account-sales'],
				dimensionValues: [{ dimensionId: 'dimension-1', valueId: 'value-1' }]
			},
			weights: ['20', '20', '20', '40'].map((percent, index) => ({ ...ACME, periodNumber: index + 1, percent }))
		};

		expect(quarters.weights?.map((weight) => weight.periodNumber)).toEqual([1, 2, 3, 4]);
	});

	it('keeps an opening balance per currency, with the unpaid documents of the control accounts', () => {
		const worksheet: IOpeningBalance = {
			...ACME,
			cutOverDate: '2027-01-01',
			state: OpeningBalanceState.DRAFT,
			mapping: { '1100 Bank': 'account-bank' },
			totals: [{ currency: 'EUR', debit: '1200.00', credit: '1000.00', difference: '200.00' }],
			lines: [
				WORKSHEET_LINE,
				{
					...WORKSHEET_LINE,
					lineNo: 2,
					accountId: 'account-receivable',
					partyType: LedgerPartyType.CONTACT,
					partyId: 'contact-1',
					documentNumber: 'INV-0001',
					documentDate: '2026-12-01',
					dueDate: '2026-12-31'
				}
			],
			version: 1
		};
		// @ts-expect-error amounts are exact decimals, never floating point numbers
		const inexact: IOpeningBalanceLine = { ...WORKSHEET_LINE, debit: 1200.5 };

		expect(worksheet.lines?.map((line) => line.partyType)).toEqual([undefined, 'CONTACT']);
		expect(typeof inexact.debit).toBe('number');
	});
});

describe('accounting contracts: stored values', () => {
	it('keeps the five classes and the period patterns the calendar offers', () => {
		expect(Object.values(LedgerAccountClass)).toEqual(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE']);
		expect(Object.values(FiscalPeriodPattern)).toEqual([
			'MONTHS',
			'QUARTERS',
			'FOUR_WEEKS',
			'WEEKS_4_4_5',
			'WEEKS_4_5_4',
			'WEEKS_5_4_4',
			'CUSTOM'
		]);
	});

	it('orders the scopes of a dimension rule from the statement to the single account', () => {
		const { STATEMENT, CLASS, CATEGORY, GROUP, ACCOUNT } = AnalyticDimensionRuleSpecificity;

		expect([STATEMENT, CLASS, CATEGORY, GROUP, ACCOUNT]).toEqual([1, 2, 3, 4, 5]);
	});

	it.each([
		['accounting_profile.state', 16, AccountingProfileState],
		['ledger_account.class', 16, LedgerAccountClass],
		['ledger_account.kind', 8, LedgerAccountKind],
		['ledger_account.expectedSide', 6, LedgerBalanceSide],
		['ledger_account.expectedSideAction', 8, LedgerExpectedSideAction],
		['ledger_account_designation.role', 64, LedgerDesignationRole],
		['ledger_account_category.marginTier', 16, LedgerMarginTier],
		['ledger_account_category.cashFlowSection', 16, CashFlowSection],
		['chart_template.reviewStatus', 16, ChartTemplateReviewStatus],
		['chart_template.origin', 16, ChartTemplateOrigin],
		['fiscal_year.pattern', 16, FiscalPeriodPattern],
		['fiscal_year.state', 8, FiscalYearState],
		['analytic_dimension.sourceKind', 16, AnalyticDimensionSourceKind],
		['analytic_dimension_rule.kind', 12, AnalyticDimensionRuleKind],
		['analytic_dimension_rule.requirement', 12, AnalyticDimensionRequirement],
		['analytic_dimension_default.ownerType', 32, AnalyticDimensionDefaultOwner],
		['analytic_split_rule.kind', 8, AnalyticSplitRuleKind],
		['analytic_split_rule.driver', 24, AnalyticAllocationDriver],
		['analytic_split_rule.state', 8, AnalyticSplitRuleState],
		['analytic_allocation_proposal.state', 12, AnalyticAllocationProposalState],
		['opening_balance.state', 12, OpeningBalanceState],
		['opening_balance_line.partyType', 16, LedgerPartyType]
	])('gives every value of %s one the column of %i characters holds', (_column, width, values) => {
		const tooLong = Object.values(values).filter((value) => value.length > width);

		expect(tooLong).toEqual([]);
	});
});
