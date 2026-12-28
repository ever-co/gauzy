import { PermissionsEnum } from '@gauzy/contracts';

/**
 * Columns a caller may never name in the `where`, `order` or `select` it sends to a list or read route, keyed by
 * entity class name. A filter or a sort on a secret answers, by which rows come back or in which order, what the
 * rows never show. Lookups a service builds itself (sign-in by code, token checks) are not affected.
 */
export const CALLER_REFUSED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
	User: ['hash', 'refreshToken', 'code', 'codeExpireAt', 'emailToken'],
	Invite: ['token', 'code'],
	EmailReset: ['code', 'token', 'expiredAt'],
	PasswordReset: ['token'],
	// The text of a sent email holds the invitation link that an answer leaves out for whoever may not issue it
	EmailHistory: ['content'],
	TenantApiKey: ['apiKey', 'apiSecret'],
	UserApiToken: ['tokenHash'],
	Token: ['tokenHash'],
	AccountDeletionRequest: ['tokenHash'],
	OAuthClient: ['clientSecretHash', 'codeSecret'],
	OrganizationTeamJoinRequest: ['code', 'token', 'expiredAt'],
	ContactCredential: [
		'passwordHash',
		'verificationToken',
		'verificationExpiresAt',
		'resetToken',
		'resetExpiresAt',
		'mfaSecret'
	],
	CustomSmtp: ['password'],
	WebhookSubscription: ['secret'],
	IntegrationSetting: ['settingsValue'],
	TenantSetting: ['value', 'valueJson'],
	// A share's token reads the shared record without signing in, and a filter on its recipient's hash tells who got it
	SharedEntity: ['token', 'tokenHash', 'tokenEncrypted', 'recipientEmailHash']
};

/**
 * The text of a comment. The comment routes answer a comment by the rules of the record it is on, which no permission
 * stands for, so nobody filters or sorts another record by it (an employee by the comments assigned to them): which
 * rows come back would tell what a comment says. Its id, its record, its dates and its state are not listed.
 */
export const COMMENT_TEXT_COLUMNS: Readonly<Record<string, readonly string[]>> = {
	Comment: ['comment']
};

/**
 * Rate columns a caller may name in `where`, `order` or `select` only while holding {@link RATE_EDITOR_PERMISSION},
 * the right that sets them. Names of columns that are not on an entity yet take effect as soon as they are.
 */
export const RATE_EDITOR_COLUMNS: Readonly<Record<string, readonly string[]>> = {
	Employee: ['payRateValue', 'payRateCurrency'],
	OrganizationProject: ['billRateValue'],
	OrganizationProjectEmployee: ['billRateValue'],
	// The pay rate and the client rates a time log stores, as on the employee and the project
	TimeLog: [
		'payRateValue',
		'payRateCurrency',
		'projectBillRateValue',
		'projectMemberBillRateValue',
		'projectBillRateCurrency',
		'projectMemberBillRateCurrency'
	]
};

export const RATE_EDITOR_PERMISSION = PermissionsEnum.ORG_EMPLOYEES_EDIT;

/**
 * Employee columns that state money: the billing rates and the averages of the employee's incomes, expenses and
 * bonuses. A caller names them in `where`, `order` or `select`, on the employee or through any relation that reaches
 * one (a time log's employee, a team's members), only while holding one of
 * {@link EMPLOYEE_MONEY_READER_PERMISSIONS}: which rows come back, or in which order, would tell the figures the rows
 * leave out (see `employee/employee-money.ts`). A time log's or a project membership's own rate is not listed here.
 */
export const EMPLOYEE_MONEY_COLUMNS: Readonly<Record<string, readonly string[]>> = {
	Employee: [
		'billRateValue',
		'billRateCurrency',
		'minimumBillingRate',
		'averageIncome',
		'averageExpenses',
		'averageBonus'
	]
};

/**
 * The rights that see every employee's money: an editor of employees, who sets their rates (ORG_EMPLOYEES_EDIT), and a
 * caller who may act for any employee (CHANGE_SELECTED_EMPLOYEE). Either one is enough.
 */
export const EMPLOYEE_MONEY_READER_PERMISSIONS: readonly PermissionsEnum[] = [
	PermissionsEnum.ORG_EMPLOYEES_EDIT,
	PermissionsEnum.CHANGE_SELECTED_EMPLOYEE
];
