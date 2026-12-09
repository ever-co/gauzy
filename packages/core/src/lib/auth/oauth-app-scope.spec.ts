import { ADVANCED_ACCESS_PERMISSIONS, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import {
	buildOAuthAppTokenGrant,
	isOAuthAppReadPermission,
	isOAuthAppTokenScopeEnforcementEnabled,
	narrowPermissionsToOAuthAppScopes,
	narrowRolesToOAuthAppScopes,
	OAUTH_APP_RESERVED_PERMISSIONS,
	oauthAppPermissionsForScopes,
	oauthAppScopesAllowWrites,
	oauthAppScopesOf,
	parseOAuthAppScope,
	readOAuthAppTokenGrant
} from './oauth-app-scope';

/**
 * Owner decision Q12 (2026-10-24): a third-party OAuth-app token carries only the scopes the user approved. These are
 * the mapping and parsing rules every enforcement point (JwtStrategy, the permission guards, RequestContext) relies on.
 */
describe('oauth-app-scope', () => {
	describe('the OAUTH_APP_TOKEN_SCOPE_ENFORCEMENT kill switch', () => {
		it.each([undefined, '', 'true', 'TRUE', '1', 'yes', 'on', 'anything'])('stays on for %p', (value) => {
			expect(isOAuthAppTokenScopeEnforcementEnabled(value)).toBe(true);
		});

		it.each(['false', 'FALSE', ' false ', '0', 'off', 'no'])('turns off for %p', (value) => {
			expect(isOAuthAppTokenScopeEnforcementEnabled(value)).toBe(false);
		});
	});

	describe('the scope → permission mapping', () => {
		it('maps `zap` to the read permissions only', () => {
			const allowed = oauthAppPermissionsForScopes(['zap']);

			for (const permission of [
				PermissionsEnum.ALL_ORG_VIEW,
				PermissionsEnum.ORG_TASK_VIEW,
				PermissionsEnum.DAILY_PLAN_READ,
				PermissionsEnum.VIEW_SALES_PIPELINES
			]) {
				expect(allowed.has(permission)).toBe(true);
			}
			for (const permission of [
				PermissionsEnum.ORG_TASK_EDIT,
				PermissionsEnum.ALL_ORG_EDIT,
				PermissionsEnum.TIME_TRACKER,
				PermissionsEnum.INTEGRATION_ADD
			]) {
				expect(allowed.has(permission)).toBe(false);
			}
		});

		it('maps `zap:write` to the other permissions, and no read permission', () => {
			const allowed = oauthAppPermissionsForScopes(['zap:write']);

			for (const permission of [
				PermissionsEnum.ORG_TASK_EDIT,
				PermissionsEnum.TIME_TRACKER,
				PermissionsEnum.INTEGRATION_ADD,
				PermissionsEnum.INTEGRATION_EDIT
			]) {
				expect(allowed.has(permission)).toBe(true);
			}
			expect([...allowed].some((permission) => isOAuthAppReadPermission(permission))).toBe(false);
		});

		it.each([['authentication'], ['profile'], ['email']])(
			'grants no permission for the identity scope `%s`',
			(scope) => {
				expect(oauthAppPermissionsForScopes([scope]).size).toBe(0);
			}
		);

		it.each([['read'], ['write'], ['admin'], ['zap:all'], ['constructor'], ['toString'], ['__proto__'], ['']])(
			'grants nothing for the unknown scope `%s`',
			(scope) => {
				expect(oauthAppPermissionsForScopes([scope]).size).toBe(0);
			}
		);

		it('grants nothing without a scope', () => {
			expect(oauthAppPermissionsForScopes([]).size).toBe(0);
		});

		it('never grants a reserved permission, whatever the scopes', () => {
			const allowed = oauthAppPermissionsForScopes(['zap', 'zap:write', 'authentication', 'profile', 'email']);

			for (const permission of OAUTH_APP_RESERVED_PERMISSIONS) {
				expect(allowed.has(permission)).toBe(false);
			}
			expect(allowed.has(PermissionsEnum.CHANGE_ROLES_PERMISSIONS)).toBe(false);
			expect(allowed.has(PermissionsEnum.TENANT_API_KEY_CREATE)).toBe(false);
			expect(allowed.has(PermissionsEnum.PROFILE_EDIT)).toBe(false);
			// The outgoing mail: SMTP settings and the templates (whose writes declare VIEW_ALL_EMAIL_TEMPLATES).
			expect(allowed.has(PermissionsEnum.CUSTOM_SMTP_VIEW)).toBe(false);
			expect(allowed.has(PermissionsEnum.CUSTOM_SMTP_EDIT)).toBe(false);
			expect(allowed.has(PermissionsEnum.VIEW_ALL_EMAIL_TEMPLATES)).toBe(false);
		});

		it('lets only a write scope run writes', () => {
			expect(oauthAppScopesAllowWrites(['zap', 'zap:write'])).toBe(true);
			expect(oauthAppScopesAllowWrites(['zap', 'authentication'])).toBe(false);
			expect(oauthAppScopesAllowWrites(['write', 'admin'])).toBe(false);
			expect(oauthAppScopesAllowWrites([])).toBe(false);
		});

		it('narrows a permission list to the allowed ones, keeping their order', () => {
			expect(
				narrowPermissionsToOAuthAppScopes(
					[PermissionsEnum.ORG_TASK_EDIT, PermissionsEnum.ORG_TASK_VIEW, PermissionsEnum.ALL_ORG_VIEW],
					['zap']
				)
			).toEqual([PermissionsEnum.ORG_TASK_VIEW, PermissionsEnum.ALL_ORG_VIEW]);
		});
	});

	/**
	 * The access management keys of the advanced access plugin stay with the user's own session, beside every key
	 * reserved before them, and reserving them leaves what an app reaches as it was.
	 */
	describe('the advanced access keys', () => {
		const ACCESS_KEYS = Object.values(ADVANCED_ACCESS_PERMISSIONS) as string[] as PermissionsEnum[];
		const EVERY_SCOPE = ['zap', 'zap:write', 'authentication', 'profile', 'email'];
		const RESERVED_BEFORE: PermissionsEnum[] = [
			PermissionsEnum.CHANGE_ROLES_PERMISSIONS,
			PermissionsEnum.SUPER_ADMIN_EDIT,
			PermissionsEnum.TENANT_ADD_EXISTING_USER,
			PermissionsEnum.TENANT_SETTING,
			PermissionsEnum.GLOBAL_SETTING,
			PermissionsEnum.TENANT_API_KEY_CREATE,
			PermissionsEnum.TENANT_API_KEY_VIEW,
			PermissionsEnum.TENANT_API_KEY_DELETE,
			PermissionsEnum.OAUTH_CLIENT_VIEW,
			PermissionsEnum.OAUTH_CLIENT_EDIT,
			PermissionsEnum.ORG_USERS_EDIT,
			PermissionsEnum.PROFILE_EDIT,
			PermissionsEnum.ORG_INVITE_EDIT,
			PermissionsEnum.CHANGE_SELECTED_ORGANIZATION,
			PermissionsEnum.INBOX_VIEW,
			PermissionsEnum.INBOX_MAILBOX_MANAGE,
			PermissionsEnum.INBOX_MAILBOX_READ_ALL,
			PermissionsEnum.VIEW_ALL_EMAILS,
			PermissionsEnum.CUSTOM_SMTP_VIEW,
			PermissionsEnum.CUSTOM_SMTP_EDIT,
			PermissionsEnum.VIEW_ALL_EMAIL_TEMPLATES,
			PermissionsEnum.ACCESS_DELETE_ACCOUNT,
			PermissionsEnum.ACCESS_DELETE_ALL_DATA,
			PermissionsEnum.IMPORT_ADD,
			PermissionsEnum.EXPORT_ADD,
			PermissionsEnum.MIGRATE_GAUZY_CLOUD
		];

		it('reserves the 24 keys beside every key reserved before them', () => {
			expect(ACCESS_KEYS).toHaveLength(24);
			expect(ACCESS_KEYS.filter((key) => !OAUTH_APP_RESERVED_PERMISSIONS.has(key))).toEqual([]);
			expect(RESERVED_BEFORE.filter((key) => !OAUTH_APP_RESERVED_PERMISSIONS.has(key))).toEqual([]);
			expect(OAUTH_APP_RESERVED_PERMISSIONS.size).toBe(RESERVED_BEFORE.length + ACCESS_KEYS.length);
		});

		it('lets no scope reach them, even when the role holds them', () => {
			const roleWithAccessKeys = [PermissionsEnum.ORG_TASK_VIEW, ...ACCESS_KEYS, PermissionsEnum.ORG_TASK_EDIT];

			expect(narrowPermissionsToOAuthAppScopes(ACCESS_KEYS, EVERY_SCOPE)).toEqual([]);
			expect(narrowPermissionsToOAuthAppScopes(roleWithAccessKeys, EVERY_SCOPE)).toEqual([
				PermissionsEnum.ORG_TASK_VIEW,
				PermissionsEnum.ORG_TASK_EDIT
			]);
		});

		it('leaves every platform permission an app reached before within its reach', () => {
			const reachedBefore = (Object.values(PermissionsEnum) as PermissionsEnum[]).filter(
				(permission) => !RESERVED_BEFORE.includes(permission)
			);
			const reachedNow = oauthAppPermissionsForScopes(EVERY_SCOPE);

			expect([...reachedNow].sort()).toEqual([...new Set(reachedBefore)].sort());
		});
	});

	/**
	 * The Zapier app requests `zap zap:write authentication` (zapier/src/authentication.ts). Every Gauzy route its
	 * triggers and actions call must stay reachable for a user whose role holds the route's permission.
	 */
	describe('the Zapier app keeps working', () => {
		const ZAPIER_SCOPES = parseOAuthAppScope('zap zap:write authentication');

		it.each([
			['GET /organization', [PermissionsEnum.ALL_ORG_VIEW]],
			['GET /organization-team', [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_TEAM_VIEW]],
			['GET /organization-projects', [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_PROJECT_VIEW]],
			['GET /tasks', [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_TASK_VIEW]],
			['GET /timesheet/timer/status(/worked)', [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.TIME_TRACKER]],
			['POST /timesheet/timer/start|stop', [PermissionsEnum.TIME_TRACKER]],
			[
				'POST|DELETE /integration/zapier/webhooks',
				[PermissionsEnum.INTEGRATION_ADD, PermissionsEnum.INTEGRATION_EDIT]
			]
		])('reaches every permission %s declares', (_route, declared) => {
			expect(narrowPermissionsToOAuthAppScopes(declared, ZAPIER_SCOPES)).toEqual(declared);
		});
	});

	describe('roles', () => {
		it('lets no scope act with a role', () => {
			expect(
				narrowRolesToOAuthAppScopes(
					[RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN, RolesEnum.EMPLOYEE],
					['zap', 'zap:write', 'authentication']
				)
			).toEqual([]);
		});
	});

	describe('the token claim', () => {
		it('splits and deduplicates the approved scope parameter', () => {
			expect(parseOAuthAppScope(' zap  zap:write zap ')).toEqual(['zap', 'zap:write']);
			expect(parseOAuthAppScope(undefined)).toEqual([]);
			expect(buildOAuthAppTokenGrant('zapier', 'zap authentication')).toEqual({
				clientId: 'zapier',
				scopes: ['zap', 'authentication']
			});
		});

		it('reads the approved scopes off the request user, null for every other caller', () => {
			expect(oauthAppScopesOf({ oauthApp: { clientId: 'zapier', scopes: ['zap'] } })).toEqual(['zap']);
			expect(oauthAppScopesOf({ oauthApp: { clientId: 'zapier', scopes: undefined as any } })).toEqual([]);
			expect(oauthAppScopesOf({})).toBeNull();
			expect(oauthAppScopesOf(null)).toBeNull();
		});

		it('reads no grant from a token without the claim (first-party, or issued before it existed)', () => {
			expect(readOAuthAppTokenGrant({ id: 'user-1', tenantId: 'tenant-1' })).toBeNull();
			expect(readOAuthAppTokenGrant({ id: 'user-1', oauthApp: null })).toBeNull();
			expect(readOAuthAppTokenGrant(null)).toBeNull();
		});

		it('reads the grant of an OAuth-app token', () => {
			expect(
				readOAuthAppTokenGrant({ id: 'user-1', oauthApp: { clientId: 'zapier', scopes: ['zap', 'zap'] } })
			).toEqual({ clientId: 'zapier', scopes: ['zap'] });
		});

		it.each([
			['a string', 'zap'],
			['an array', ['zap']],
			['a bad scope list', { clientId: 'x', scopes: 'zap' }]
		])('fails closed on a malformed claim (%s): an OAuth-app token with no scope', (_label, claim) => {
			expect(readOAuthAppTokenGrant({ id: 'user-1', oauthApp: claim })).toEqual(
				expect.objectContaining({ scopes: [] })
			);
		});
	});
});
