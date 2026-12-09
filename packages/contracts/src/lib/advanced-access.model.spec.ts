import {
	AccessAlertAction,
	AccessAlertKind,
	AccessAlertSeverity,
	AccessAlertState,
	AccessReasonSource,
	ACCESS_CUSTOM_PERMISSION_PREFIX,
	ACCESS_TENANT_WIDE_SCOPE_KEY,
	ADVANCED_ACCESS_PERMISSIONS,
	ADVANCED_ACCESS_SETTING_KEYS,
	AuditActorType,
	AuditCategory,
	AuditOutcome,
	BundleAssignmentSource,
	CredentialConsentMode,
	CredentialKind,
	ElevationState,
	FieldAccessMode,
	IAccessBundleAssignment,
	IAccessExplanation,
	IAccessRecordShare,
	IAccessUserState,
	IAuditEventInput,
	IAuditSink,
	IAuthorizationStateContributor,
	IdentityProviderKind,
	IdentityProviderStatus,
	IFieldAccessDecision,
	IFieldAccessPolicy,
	ImpersonationMode,
	IOneTimeCodeService,
	IRecordAccessFilter,
	IRecordShare,
	IRecordShares,
	ISignInDecision,
	ISignInPolicy,
	IViewer,
	NetworkMode,
	OneTimeCodeChannel,
	PageGateMode,
	PolicyVersionSource,
	RecordRight,
	RecordRuleScope,
	RecordShareRight,
	ReviewDecision,
	ReviewItemKind,
	RoleBundleSource,
	SecondFactorKind,
	SecondFactorMode,
	ShareAudienceType,
	SignInDecisionOutcome,
	SignInDenyReason,
	SignInMethod,
	StoredUserType,
	UserTypeEnum
} from './advanced-access.model';
import {
	IPersonalDataHandler,
	IPrivacyRecordRef,
	IPrivacyRequest,
	IRetentionSource,
	ISubjectRef,
	PrivacyAction,
	PrivacyRequestKind,
	PrivacyRequestOrigin,
	PrivacyRequestState,
	ResidencyMode,
	RETENTION_KEEP,
	RetentionAction,
	RetentionSourceCategory,
	SubjectKind
} from './privacy.model';
import {
	IRecordRef,
	IRecordType,
	RecordTypeOriginEnum,
	RecordTypeRightEnum,
	RecordTypeScopeEnum
} from './record-type.model';
import { IUser } from './user.model';

const ACME = '3a6c9e20-0000-4000-8000-000000000001';
const ACME_EU = '3a6c9e20-0000-4000-8000-000000000002';
const MARIE = '3a6c9e20-0000-4000-8000-000000000003';
const SCOPE = { tenantId: ACME, organizationId: ACME_EU };

const MARIE_VIEWER: IViewer = {
	tenantId: ACME,
	userId: MARIE,
	organizationId: ACME_EU,
	organizationIds: [ACME_EU],
	permissions: ['ORG_CONTACT_VIEW'],
	userType: UserTypeEnum.INTERNAL
};

/** The stored columns of the plan and the enums whose values they hold. */
const STORED_ENUMS: Array<{ column: string; width: number; values: string[] }> = [
	{ column: 'access_user_state.userType', width: 8, values: [UserTypeEnum.INTERNAL, UserTypeEnum.PORTAL] },
	{ column: 'access_role_bundle.source', width: 8, values: Object.values(RoleBundleSource) },
	{ column: 'access_bundle_assignment.source', width: 10, values: Object.values(BundleAssignmentSource) },
	{ column: 'access_page_gate.mode', width: 6, values: Object.values(PageGateMode) },
	{ column: 'access_field_rule.mode', width: 10, values: Object.values(FieldAccessMode) },
	{ column: 'access_record_rule.scope', width: 12, values: Object.values(RecordRuleScope) },
	{ column: 'access_record_rule.rights', width: 64, values: [Object.values(RecordRight).join(',')] },
	{ column: 'access_record_share.audienceType', width: 6, values: Object.values(ShareAudienceType) },
	{ column: 'access_record_share.rights', width: 16, values: Object.values(RecordShareRight) },
	{ column: 'access_sign_in_policy.secondFactor', width: 8, values: Object.values(SecondFactorMode) },
	{ column: 'access_sign_in_policy.networkMode', width: 8, values: Object.values(NetworkMode) },
	{ column: 'access_identity_provider.kind', width: 6, values: Object.values(IdentityProviderKind) },
	{ column: 'access_identity_provider.status', width: 10, values: Object.values(IdentityProviderStatus) },
	{ column: 'access_one_time_code.channel', width: 8, values: Object.values(OneTimeCodeChannel) },
	{ column: 'access_credential_policy.credentialKind', width: 16, values: Object.values(CredentialKind) },
	{ column: 'access_credential_policy.consent', width: 8, values: Object.values(CredentialConsentMode) },
	{ column: 'access_elevation.state', width: 10, values: Object.values(ElevationState) },
	{ column: 'access_impersonation.mode', width: 5, values: Object.values(ImpersonationMode) },
	{ column: 'access_audit_event.category', width: 16, values: Object.values(AuditCategory) },
	{ column: 'access_audit_event.outcome', width: 8, values: Object.values(AuditOutcome) },
	{ column: 'access_alert.kind', width: 24, values: Object.values(AccessAlertKind) },
	{ column: 'access_alert.severity', width: 8, values: Object.values(AccessAlertSeverity) },
	{ column: 'access_alert.state', width: 14, values: Object.values(AccessAlertState) },
	{ column: 'access_alert.actionTaken', width: 24, values: Object.values(AccessAlertAction) },
	{ column: 'access_review_item.itemKind', width: 10, values: Object.values(ReviewItemKind) },
	{ column: 'access_review_item.decision', width: 8, values: Object.values(ReviewDecision) },
	{ column: 'access_policy_version.source', width: 8, values: Object.values(PolicyVersionSource) },
	{ column: 'privacy_request.kind', width: 8, values: Object.values(PrivacyRequestKind) },
	{ column: 'privacy_request.subjectKind', width: 16, values: Object.values(SubjectKind) },
	{ column: 'privacy_request.requestedBy', width: 8, values: Object.values(PrivacyRequestOrigin) },
	{ column: 'privacy_request.state', width: 10, values: Object.values(PrivacyRequestState) },
	{ column: 'privacy_request_step.action', width: 12, values: Object.values(PrivacyAction) },
	{ column: 'privacy_retention_policy.action', width: 10, values: Object.values(RetentionAction) },
	{ column: 'privacy_residency_policy.mode', width: 6, values: Object.values(ResidencyMode) }
];

/** The 24 keys of plan §9, in its order. */
const PLAN_PERMISSIONS = [
	'ACCESS_BUNDLES_MANAGE',
	'ACCESS_PROFILES_MANAGE',
	'ACCESS_FIELD_RULES_MANAGE',
	'ACCESS_RECORD_RULES_MANAGE',
	'ACCESS_RECORD_SHARE',
	'ACCESS_PUBLIC_LINKS_CREATE',
	'ACCESS_USER_TYPES_MANAGE',
	'ACCESS_SIGN_IN_POLICIES_MANAGE',
	'ACCESS_IDENTITY_PROVIDERS_MANAGE',
	'ACCESS_API_KEYS_OWN',
	'ACCESS_API_KEYS_MANAGE',
	'ACCESS_AGENTS_MANAGE',
	'ACCESS_ELEVATION_REQUEST',
	'ACCESS_ELEVATION_APPROVE',
	'ACCESS_IMPERSONATE',
	'ACCESS_AUDIT_VIEW',
	'ACCESS_AUDIT_EXPORT',
	'ACCESS_SECURITY_ALERTS_VIEW',
	'ACCESS_REVIEWS_MANAGE',
	'ACCESS_POLICIES_MANAGE',
	'ACCESS_SIMULATE',
	'ACCESS_SECURITY_SETTINGS_MANAGE',
	'PRIVACY_REQUESTS_MANAGE',
	'PRIVACY_POLICIES_MANAGE'
];

/** A query builder of no ORM in particular: the filter port names none. */
interface IRecordingQueryBuilder {
	conditions: string[];
}

/** The part a decision's mask keeps, read the way a projection reads it: none when no mask applies. */
function maskKeptBy(decision: IFieldAccessDecision): string | null | undefined {
	if (decision.mode === FieldAccessMode.MASKED) {
		return decision.maskKeep;
	}
	return undefined;
}

/** The second factors a decision asks for, read the way a sign-in path reads it. */
function challengeFactorsOf(decision: ISignInDecision): SecondFactorKind[] {
	if (decision.outcome === SignInDecisionOutcome.CHALLENGE) {
		return decision.factors;
	}
	return [];
}

describe('advanced access contracts', () => {
	it('fits every stored enum value in the width of its column', () => {
		const tooWide = STORED_ENUMS.flatMap(({ column, width, values }) =>
			values.filter((value) => value.length > width).map((value) => `${column}: ${value}`)
		);

		expect(tooWide).toEqual([]);
	});

	it('names the 24 permissions of the plan, each by its own value', () => {
		const entries = Object.entries(ADVANCED_ACCESS_PERMISSIONS);

		expect(entries.map(([, value]) => value)).toEqual(PLAN_PERMISSIONS);
		for (const [key, value] of entries) {
			expect(key).toBe(value);
			expect(value).toMatch(/^(ACCESS|PRIVACY)_[A-Z_]+$/);
		}
	});

	it('names every setting under access, the upload ones under access.upload', () => {
		const keys: string[] = Object.values(ADVANCED_ACCESS_SETTING_KEYS);

		expect(new Set(keys).size).toBe(keys.length);
		for (const key of keys) {
			expect(key).toMatch(/^access\.[a-z]+\.[a-zA-Z]+$/);
		}
		expect(keys.filter((key) => key.startsWith('access.upload.'))).toHaveLength(7);
		expect(keys).toEqual(
			expect.arrayContaining([
				'access.security.contact',
				'access.impersonation.notifyTarget',
				'access.sharing.enabled',
				'access.links.maxDays',
				'access.roles.refuseDeactivateInUse',
				'access.keys.requireExpiry',
				'access.keys.maxDays',
				'access.privacy.accountDeletionAsErasure'
			])
		);
	});

	it('stores no agent type: an agent is recognized from its employee', () => {
		const state: IAccessUserState = {
			...SCOPE,
			userId: MARIE,
			userType: UserTypeEnum.INTERNAL,
			forcePasswordChange: false,
			grantsVersion: 1,
			isBreakGlass: false
		};
		// @ts-expect-error an agent user type is derived, never stored
		const agent: StoredUserType = UserTypeEnum.AGENT;

		expect(state.userType).toBe('INTERNAL');
		expect(agent).toBe('AGENT');
	});

	it('keys a tenant-wide assignment by the tenant-wide scope key', () => {
		const assignment: IAccessBundleAssignment = {
			tenantId: ACME,
			userId: MARIE,
			bundleId: 'bundle-1',
			scopeKey: ACCESS_TENANT_WIDE_SCOPE_KEY,
			validFrom: new Date('2026-11-29T09:00:00.000Z'),
			source: BundleAssignmentSource.MANUAL,
			grantedByUserId: MARIE
		};

		expect(assignment.scopeKey).toBe('*');
		expect(`${ACCESS_CUSTOM_PERMISSION_PREFIX}acme.approve-discount`).toBe('custom:acme.approve-discount');
	});

	it('types an authorization contributor that adds bundle keys and one that narrows to a scope', async () => {
		const bundles: IAuthorizationStateContributor = {
			contribute: async () => ({ add: ['ACCESS_RECORD_SHARE'] })
		};
		const keyScope: IAuthorizationStateContributor = {
			contribute: async (_user, base) => ({ restrictTo: base.permissions.filter((key) => key.endsWith('_VIEW')) })
		};
		const marie = { id: MARIE, tenantId: ACME } as IUser;
		const base = { roleId: 'role-employee', permissions: ['ORG_CONTACT_VIEW', 'ORG_CONTACT_EDIT'] };

		const added = await bundles.contribute(marie, base, { tenantId: ACME });
		const narrowed = await keyScope.contribute(marie, base, {
			tenantId: ACME,
			credential: { kind: CredentialKind.USER_API_TOKEN, id: 'token-1' }
		});

		expect(added).toEqual({ add: ['ACCESS_RECORD_SHARE'] });
		expect(narrowed).toEqual({ restrictTo: ['ORG_CONTACT_VIEW'] });
	});

	it('types a record filter over any query builder, and its explanation', async () => {
		const filter: IRecordAccessFilter<IRecordingQueryBuilder> = {
			apply: (queryBuilder, recordType, viewer) => {
				queryBuilder.conditions.push(`${recordType}.ownerId = ${viewer.userId}`);
			},
			can: async (_recordType, recordId) => recordId === 'contact-1',
			explain: async (recordType, recordId): Promise<IAccessExplanation> => ({
				recordType,
				recordId,
				decisions: [
					{
						right: RecordRight.READ,
						allowed: false,
						reasons: [{ source: AccessReasonSource.RULE_MISSING, ref: 'rule-own-contacts' }]
					}
				]
			})
		};
		const queryBuilder: IRecordingQueryBuilder = { conditions: [] };

		filter.apply(queryBuilder, 'contact', MARIE_VIEWER, RecordRight.READ);
		const explanation = await filter.explain('contact', 'contact-2', MARIE_VIEWER);

		expect(queryBuilder.conditions).toEqual([`contact.ownerId = ${MARIE}`]);
		expect(await filter.can('contact', 'contact-1', MARIE_VIEWER, RecordRight.EDIT)).toBe(true);
		expect(explanation.decisions[0].reasons[0].source).toBe('RULE_MISSING');
	});

	it('types a field policy that answers one decision per field asked, a mask always with the part it keeps', async () => {
		const rules: Record<string, IFieldAccessDecision> = {
			iban: { mode: FieldAccessMode.MASKED, maskKeep: 'last4' },
			salary: { mode: FieldAccessMode.MASKED, maskKeep: null },
			notes: { mode: FieldAccessMode.HIDDEN },
			name: { mode: FieldAccessMode.EDITABLE }
		};
		const policy: IFieldAccessPolicy = {
			decide: async (_recordType, fieldPaths) => Object.fromEntries(fieldPaths.map((path) => [path, rules[path]]))
		};
		// @ts-expect-error a masked field names the part its mask keeps, null for the whole value
		const maskOfNothing: IFieldAccessDecision = { mode: FieldAccessMode.MASKED };
		// @ts-expect-error only a masked field carries a mask
		const hiddenWithMask: IFieldAccessDecision = { mode: FieldAccessMode.HIDDEN, maskKeep: 'last4' };

		const decisions = await policy.decide('employee', ['iban', 'salary', 'notes', 'name'], MARIE_VIEWER);

		expect(maskKeptBy(decisions['iban'])).toBe('last4');
		expect(maskKeptBy(decisions['salary'])).toBeNull();
		expect(maskKeptBy(decisions['notes'])).toBeUndefined();
		expect(decisions['name']).toEqual({ mode: 'EDITABLE' });
		expect(maskOfNothing.mode).toBe('MASKED');
		expect(hiddenWithMask.mode).toBe('HIDDEN');
	});

	it('types the three answers of a sign-in policy, a refusal always with its reason', async () => {
		const policy: ISignInPolicy = {
			beforePrimary: async (context) => {
				if (context.method === SignInMethod.PASSWORD) {
					return { outcome: SignInDecisionOutcome.DENY, reason: SignInDenyReason.PROVIDER_ENFORCED };
				}
				return { outcome: SignInDecisionOutcome.ALLOW };
			},
			afterPrimary: async () => ({
				outcome: SignInDecisionOutcome.CHALLENGE,
				factors: [SecondFactorKind.AUTHENTICATOR_APP, SecondFactorKind.EMAIL_CODE]
			}),
			onRefresh: async () => ({ outcome: SignInDecisionOutcome.ALLOW })
		};
		// @ts-expect-error a refusal names its reason
		const unexplained: ISignInDecision = { outcome: SignInDecisionOutcome.DENY };

		const refused = await policy.beforePrimary({ email: 'marie@example.com', method: SignInMethod.PASSWORD });
		const challenged = await policy.afterPrimary({ tenantId: ACME, userId: MARIE, method: SignInMethod.PASSWORD });
		const refreshed = await policy.onRefresh({ tenantId: ACME, userId: MARIE, issuedAt: new Date() });

		expect(refused).toEqual({ outcome: 'DENY', reason: 'PROVIDER_ENFORCED' });
		expect(challengeFactorsOf(challenged)).toEqual(['AUTHENTICATOR_APP', 'EMAIL_CODE']);
		expect(challengeFactorsOf(refreshed)).toEqual([]);
		expect(unexplained.outcome).toBe('DENY');
	});

	it('types the one-time codes, the audit sink and the share port', async () => {
		const issued: string[] = [];
		const codes: IOneTimeCodeService = {
			issue: async (input) => {
				issued.push(`${input.purpose}:${input.channel}`);
				return { expiresAt: new Date('2026-11-29T09:10:00.000Z') };
			},
			verify: async (input) => input.code === '123456'
		};
		const recorded: IAuditEventInput[] = [];
		const sink: IAuditSink = {
			record: async (event) => {
				recorded.push(event);
			}
		};
		const shares: IAccessRecordShare[] = [];
		const sharePort: IRecordShares = {
			list: async () => shares.map((share, index): IRecordShare => ({ ...share, id: `share-${index}` })),
			sharedWith: async (recordType) =>
				shares.filter((share) => share.recordType === recordType).map((share) => share.recordId),
			grant: async (input, actor) => {
				const share: IAccessRecordShare = { ...input, tenantId: actor.tenantId, sharedByUserId: actor.userId };
				shares.push(share);
				return { ...share, id: `share-${shares.length - 1}` };
			},
			revoke: async () => undefined
		};

		await codes.issue({
			purpose: 'portal.sign-in',
			recipient: 'marie@example.com',
			channel: OneTimeCodeChannel.EMAIL
		});
		await sink.record({
			tenantId: ACME,
			category: AuditCategory.EXPORT,
			action: 'report.downloaded',
			outcome: AuditOutcome.SUCCESS,
			actorType: AuditActorType.USER,
			actorUserId: MARIE,
			sourceKind: 'report_run',
			sourceRef: 'run-1',
			summary: 'Downloaded the open invoices report'
		});
		const granted = await sharePort.grant(
			{
				recordType: 'report_definition',
				recordId: 'report-1',
				audienceType: ShareAudienceType.TEAM,
				audienceId: 'team-sales',
				rights: RecordShareRight.READ
			},
			MARIE_VIEWER
		);

		expect(issued).toEqual(['portal.sign-in:EMAIL']);
		expect(await codes.verify({ purpose: 'portal.sign-in', recipient: 'marie@example.com', code: '123456' })).toBe(
			true
		);
		expect(recorded[0].sourceRef).toBe('run-1');
		expect(granted).toEqual(expect.objectContaining({ id: 'share-0', sharedByUserId: MARIE }));
		expect(await sharePort.sharedWith('report_definition', MARIE_VIEWER, RecordRight.READ)).toEqual(['report-1']);
		expect(await sharePort.list('report_definition', 'report-1')).toHaveLength(1);
	});

	it('types a personal-data handler and a retention source a feature declares', async () => {
		const handler: IPersonalDataHandler<{ transactionId: string }> = {
			key: 'acme.contacts',
			subjectKinds: [SubjectKind.CONTACT_PERSON],
			recordType: 'contact',
			find: async (subject) => [{ recordType: 'contact', recordId: `contact-of-${subject.email}` }],
			export: async (_subject, writer) => writer.addRecords('contact', [{ name: 'Marie' }]),
			erase: async (_subject, refs) =>
				refs.map((ref) => ({ ref, action: PrivacyAction.PSEUDONYMIZE, reason: 'Confirmed invoices' }))
		};
		const kept: IRetentionSource = {
			kind: 'activity_log',
			labels: { en: 'Activity log' },
			category: RetentionSourceCategory.LOG,
			defaultKeepFor: RETENTION_KEEP,
			anchors: ['createdAt'],
			actions: [RetentionAction.DELETE],
			count: async () => 0,
			apply: async () => ({ matched: 0, applied: 0, skippedHeld: 0, done: true })
		};
		const subject = { tenantId: ACME, kind: SubjectKind.CONTACT_PERSON, email: 'marie@example.com' };

		const refs = await handler.find(subject);
		const results = await handler.erase(subject, refs, { transactionId: 'tx-1' });

		expect(results).toEqual([{ ref: refs[0], action: 'PSEUDONYMIZE', reason: 'Confirmed invoices' }]);
		expect(kept.defaultKeepFor).toBe('KEEP');
		expect(Object.values(PrivacyAction)).toContain('ANONYMIZE');
	});

	it('hands a record a handler found to anything that takes the platform record reference', () => {
		const found: IPrivacyRecordRef = { recordType: 'contact', recordId: 'contact-1', organizationId: 'org-1' };
		const platformRef: IRecordRef = found;

		expect(platformRef).toEqual({ recordType: 'contact', recordId: 'contact-1', organizationId: 'org-1' });
	});

	it('finds a subject by an id, an email or both, never by neither', () => {
		const byId: ISubjectRef = { tenantId: ACME, kind: SubjectKind.EMPLOYEE, id: 'employee-1' };
		const byEmail: ISubjectRef = { tenantId: ACME, kind: SubjectKind.CANDIDATE, email: 'marie@example.com' };
		const byBoth: ISubjectRef = { ...byId, kind: SubjectKind.USER, email: 'marie@example.com' };
		// @ts-expect-error a subject reference names at least an id or an email
		const byNothing: ISubjectRef = { tenantId: ACME, kind: SubjectKind.CONTACT_PERSON };

		expect([byId.id, byEmail.email, byBoth.id, byBoth.email]).toEqual([
			'employee-1',
			'marie@example.com',
			'employee-1',
			'marie@example.com'
		]);
		expect(byNothing.kind).toBe('CONTACT_PERSON');
	});

	it('reads the subject kind of a privacy request from its subject reference only', () => {
		const request: IPrivacyRequest = {
			...SCOPE,
			kind: PrivacyRequestKind.ERASURE,
			subjectRef: { tenantId: ACME, kind: SubjectKind.CONTACT_PERSON, email: 'marie@example.com' },
			requestedBy: PrivacyRequestOrigin.PUBLIC,
			state: PrivacyRequestState.RECEIVED,
			dueAt: new Date('2026-12-29T00:00:00.000Z')
		};
		const twoKinds: IPrivacyRequest = {
			...request,
			// @ts-expect-error the kind lives on the subject reference, so a second copy cannot disagree with it
			subjectKind: SubjectKind.USER
		};

		expect(request.subjectRef.kind).toBe('CONTACT_PERSON');
		expect(twoKinds.subjectRef.kind).toBe('CONTACT_PERSON');
	});

	it('keeps a record type valid without the access part, and maps matrix columns to permissions with it', () => {
		const declaredToday: IRecordType = {
			key: 'Contact',
			origin: RecordTypeOriginEnum.CORE,
			labels: { singular: 'Contact', plural: 'Contacts' },
			scope: RecordTypeScopeEnum.ORGANIZATION,
			permissions: { view: ['ORG_CONTACT_VIEW'], edit: ['ORG_CONTACT_EDIT'] }
		};
		const withAccess: IRecordType = {
			...declaredToday,
			access: {
				ownerPaths: ['createdByUserId'],
				organizationPath: 'organizationId',
				masterRefs: [{ masterType: 'warehouse', path: 'warehouseId' }],
				supportsRules: true,
				publicFields: ['name'],
				rightPermissions: {
					[RecordTypeRightEnum.VIEW]: ['ORG_CONTACT_VIEW'],
					[RecordTypeRightEnum.EDIT]: ['ORG_CONTACT_EDIT']
				}
			}
		};

		expect(declaredToday.access).toBeUndefined();
		expect(withAccess.access.rightPermissions.VIEW).toEqual(['ORG_CONTACT_VIEW']);
		expect(Object.values(RecordTypeRightEnum)).toHaveLength(9);
	});
});
