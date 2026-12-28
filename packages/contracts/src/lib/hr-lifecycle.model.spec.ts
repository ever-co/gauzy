import * as contracts from '../index';
import { EmployeeKindEnum, PayPeriodEnum } from './employee.model';
import {
	EmployeeExternalIdSystemEnum,
	EmployeeGroupKindEnum,
	EmployeeGroupMemberSourceEnum,
	EmployeePayMethodEnum,
	EmploymentStatusEnum,
	ExitInterviewOutcomeEnum,
	FinalSettlementLineDirectionEnum,
	GrievanceStatusEnum,
	HR_LIFECYCLE_EVENT_NAMES,
	HR_LIFECYCLE_LIMITS,
	HrApproverKindEnum,
	HrApproverRuleEnum,
	HrEventKindEnum,
	HrEventPropertyEnum,
	HrLifecycleErrorCode,
	HrLifecycleEventName,
	HrMailPreferenceEnum,
	HrQuestionnaireKindEnum,
	IFinalSettlementSource,
	IHrActiveEmployeeCheck,
	IHrApproverResolver,
	IHrDirectory,
	IHrEmployeeRecord,
	IHrEmployeeRuleContext,
	IHrEventInput,
	IHrEventPreview,
	IHrLifecycleEventPayloads,
	IHrOverviewBlockSource,
	IHrReportingLine,
	IHrScope,
	IHrSignatures,
	ILifecycleProcessStartInput,
	LifecycleActivityKindEnum,
	LifecycleActivityOwnerTypeEnum,
	LifecycleKindEnum,
	SensitiveFieldGroupEnum,
	SeparationKindEnum,
	SignatureRequestStatusEnum,
	SignerTypeEnum,
	SkillProficiency,
	SkillRatingSourceEnum
} from './hr-lifecycle.model';

const SCOPE: IHrScope = {
	tenantId: '6f0a4c10-0000-4000-8000-000000000001',
	organizationId: '6f0a4c10-0000-4000-8000-000000000002'
};
const ANA = '6f0a4c10-0000-4000-8000-000000000003';
const BO = '6f0a4c10-0000-4000-8000-000000000004';
const SALES = '6f0a4c10-0000-4000-8000-000000000005';
const BERLIN = '6f0a4c10-0000-4000-8000-000000000006';
const RECORD = '6f0a4c10-0000-4000-8000-000000000007';

/** One payload per event: a name without a payload, or a payload of the wrong shape, does not compile. */
const SAMPLE_EVENTS: { [Name in HrLifecycleEventName]: IHrLifecycleEventPayloads[Name] } = {
	'hr.employee.hired': { employeeId: ANA, candidateId: RECORD, processId: RECORD, startedWorkOn: '2027-02-01' },
	'hr.employee.placement_changed': {
		employeeId: ANA,
		properties: [HrEventPropertyEnum.MANAGER],
		effectiveDate: '2027-02-01'
	},
	'hr.event.applied': {
		eventId: RECORD,
		employeeId: ANA,
		kind: HrEventKindEnum.TRANSFER,
		effectiveDate: '2027-02-01'
	},
	'hr.event.cancelled': {
		eventId: RECORD,
		employeeId: ANA,
		kind: HrEventKindEnum.PROMOTION,
		effectiveDate: '2027-02-01'
	},
	'hr.process.started': {
		processId: RECORD,
		kind: LifecycleKindEnum.ONBOARDING,
		employeeId: null,
		candidateId: RECORD
	},
	'hr.process.completed': {
		processId: RECORD,
		kind: LifecycleKindEnum.SEPARATION,
		employeeId: ANA,
		candidateId: null
	},
	'hr.activity.due': {
		activityId: RECORD,
		processId: RECORD,
		kind: LifecycleActivityKindEnum.TASK,
		dueDate: '2027-02-03'
	},
	'hr.activity.failed': {
		activityId: RECORD,
		processId: RECORD,
		kind: LifecycleActivityKindEnum.AUTOMATED_ACTION,
		dueDate: '2027-02-03',
		failureReason: 'The team was deleted'
	},
	'hr.separation.started': {
		separationId: RECORD,
		employeeId: ANA,
		kind: SeparationKindEnum.RESIGNATION,
		endOfWorkDate: null
	},
	'hr.separation.completed': {
		separationId: RECORD,
		employeeId: ANA,
		kind: SeparationKindEnum.END_OF_CONTRACT,
		endOfWorkDate: '2027-03-31'
	},
	'hr.document.expiring': { employeeDocumentId: RECORD, employeeId: ANA, typeId: RECORD, expiresOn: '2027-04-01' },
	'hr.document.signed': { signatureRequestId: RECORD, recordType: 'employment_contract', recordId: RECORD },
	'hr.grievance.raised': { grievanceId: RECORD, status: GrievanceStatusEnum.OPEN },
	'hr.grievance.resolved': { grievanceId: RECORD, status: GrievanceStatusEnum.RESOLVED },
	'document.final_settlement.confirmed': {
		settlementId: RECORD,
		separationId: RECORD,
		employeeId: ANA,
		currency: 'EUR',
		netTotal: '1250.50'
	},
	'document.final_settlement.cancelled': {
		settlementId: RECORD,
		separationId: RECORD,
		employeeId: ANA,
		currency: 'EUR',
		netTotal: '1250.50'
	},
	'hr.employee.pay_change.applied': {
		eventId: RECORD,
		employeeId: ANA,
		change: {
			billRateValue: '42.00',
			billRateCurrency: 'EUR',
			payPeriod: PayPeriodEnum.MONTHLY,
			effectiveDate: '2027-02-01'
		}
	}
};

/** The stored columns whose width the plan fixes, and the enums whose values they hold. */
const STORED_ENUMS: Array<{ column: string; width: number; values: string[] }> = [
	{ column: 'employee.employmentStatus', width: 16, values: Object.values(EmploymentStatusEnum) },
	{ column: 'employee_hr_profile.payMethod', width: 16, values: Object.values(EmployeePayMethodEnum) },
	{ column: 'employee_hr_profile.hrMailPreference', width: 16, values: Object.values(HrMailPreferenceEnum) },
	{ column: 'employee_external_id.system', width: 32, values: Object.values(EmployeeExternalIdSystemEnum) },
	{ column: 'employee_group.kind', width: 16, values: Object.values(EmployeeGroupKindEnum) },
	{ column: 'employee_group_member.source', width: 16, values: Object.values(EmployeeGroupMemberSourceEnum) },
	{ column: 'hr_approver.kind', width: 24, values: Object.values(HrApproverKindEnum) },
	{ column: 'employee_skill_rating.source', width: 16, values: Object.values(SkillRatingSourceEnum) },
	{ column: 'hr_event.kind', width: 24, values: Object.values(HrEventKindEnum) },
	{ column: 'hr_event_change.property', width: 40, values: Object.values(HrEventPropertyEnum) },
	{ column: 'lifecycle_template_activity.kind', width: 24, values: Object.values(LifecycleActivityKindEnum) },
	{
		column: 'lifecycle_template_activity.ownerType',
		width: 16,
		values: Object.values(LifecycleActivityOwnerTypeEnum)
	},
	{ column: 'separation.kind', width: 24, values: Object.values(SeparationKindEnum) },
	{ column: 'hr_questionnaire_version.kind', width: 16, values: Object.values(HrQuestionnaireKindEnum) },
	{ column: 'exit_interview.outcome', width: 16, values: Object.values(ExitInterviewOutcomeEnum) }
];

describe('HR lifecycle contracts', () => {
	it('fits every stored enum value in the width of its column', () => {
		const tooWide = STORED_ENUMS.flatMap(({ column, width, values }) =>
			values.filter((value) => value.length > width).map((value) => `${column}: ${value}`)
		);

		expect(tooWide).toEqual([]);
	});

	it('gives every event one payload, named hr.* or as the document that is confirmed', () => {
		const names = Object.values(HR_LIFECYCLE_EVENT_NAMES);

		expect(Object.keys(SAMPLE_EVENTS).sort()).toEqual([...names].sort());
		for (const name of names) {
			expect(name).toMatch(/^(hr(\.[a-z_]+){2,3}|document\.final_settlement\.[a-z]+)$/);
		}
	});

	it('says nothing about who raised a grievance, or about whom, in its events', () => {
		for (const name of ['hr.grievance.raised', 'hr.grievance.resolved'] as const) {
			expect(Object.keys(SAMPLE_EVENTS[name]).sort()).toEqual(['grievanceId', 'status']);
		}
	});

	it('answers a refusal with a code that names itself', () => {
		for (const [key, code] of Object.entries(HrLifecycleErrorCode)) {
			expect(code).toBe(key);
			expect(code).toMatch(/^HR_[A-Z_]+$/);
		}
	});

	it('rates skills from 1 to 5', () => {
		const scale: SkillProficiency[] = [1, 2, 3, 4, 5];

		expect(scale[0]).toBe(HR_LIFECYCLE_LIMITS.minProficiency);
		expect(scale[scale.length - 1]).toBe(HR_LIFECYCLE_LIMITS.maxProficiency);
	});

	it('exports one distinct injection token per port, named as itself', () => {
		const tokens = [
			'HR_REPORTING_LINE',
			'HR_APPROVER_RESOLVER',
			'HR_ACTIVE_EMPLOYEE_CHECK',
			'HR_DIRECTORY',
			'HR_EMPLOYEE_RULE_CONTEXT',
			'HR_SIGNATURES',
			'HR_WORKING_CALENDAR',
			'HR_AUTOMATION_ACTIONS',
			'HR_APPROVALS',
			'HR_ASSISTANT',
			'HR_PRINT',
			'HR_PAYROLL_HANDOFF',
			'HR_CUSTODY',
			'HR_SETTLEMENT_SOURCE',
			'HR_OVERVIEW_BLOCK_SOURCE'
		];

		for (const token of tokens) {
			expect((contracts as Record<string, unknown>)[token]).toBe(token);
		}
	});

	it('describes a record whose withheld groups are left out, not emptied', () => {
		const record: IHrEmployeeRecord = {
			employeeId: ANA,
			fullName: 'Ana Example',
			kind: EmployeeKindEnum.HUMAN,
			employeeNumber: 'EMP-00007',
			employmentStatus: EmploymentStatusEnum.ACTIVE,
			reportsToEmployeeId: BO,
			primaryDepartmentId: SALES,
			organizationPositionId: null,
			employeeLevelId: null,
			startedWorkOn: '2026-01-05',
			endWork: null,
			profile: { employeeId: ANA, branchId: BERLIN, dailySummary: false, version: 1 },
			withheldGroups: [SensitiveFieldGroupEnum.PERSONAL, SensitiveFieldGroupEnum.HEALTH]
		};

		expect(record).not.toHaveProperty('personalDetail');
		expect(record.withheldGroups).toEqual(['PERSONAL', 'HEALTH']);
	});

	it('describes a dated event and its preview, and an onboarding start', () => {
		const input: IHrEventInput = {
			employeeId: ANA,
			kind: HrEventKindEnum.TRANSFER,
			effectiveDate: '2027-02-01',
			changes: [{ property: HrEventPropertyEnum.PRIMARY_DEPARTMENT, newValue: SALES }],
			preview: true
		};
		const preview: IHrEventPreview = {
			employeeId: input.employeeId,
			changes: input.changes.map((change) => ({ ...change, oldValue: null })),
			needsApproval: false,
			conflicts: [
				{ code: HrLifecycleErrorCode.HR_LATER_EVENT_CHANGED, message: 'Changed later', eventId: RECORD }
			]
		};
		const start: ILifecycleProcessStartInput = {
			kind: LifecycleKindEnum.ONBOARDING,
			candidateId: RECORD,
			startDate: '2027-02-01'
		};

		expect(preview.changes).toEqual([{ property: 'primaryDepartmentId', newValue: SALES, oldValue: null }]);
		expect(start.employeeId).toBeUndefined();
	});

	it('lets a feature provide each port with plain objects', async () => {
		const reportingLine: IHrReportingLine = {
			managerOf: async (employeeId) => (employeeId === ANA ? BO : null),
			chain: async (employeeId, _scope, depth = Infinity) => (employeeId === ANA ? [BO] : []).slice(0, depth),
			reports: async (employeeId) => (employeeId === BO ? [ANA] : [])
		};
		const approvers: IHrApproverResolver = {
			resolve: async (employeeId, _kind, scope) => {
				const manager = await reportingLine.managerOf(employeeId, scope);
				return manager && { approverEmployeeId: manager, rule: HrApproverRuleEnum.REPORTING_LINE };
			}
		};
		const activeCheck: IHrActiveEmployeeCheck = { check: async () => ({ active: false, refuse: false }) };
		const directory: IHrDirectory = {
			find: async () => [],
			findByExternalId: async (system, value) =>
				system === EmployeeExternalIdSystemEnum.PAYROLL_PROVIDER && value === '4711'
					? { employeeId: ANA, organizationId: SCOPE.organizationId }
					: null,
			branches: async () => [{ name: 'Berlin', code: 'BER', timeZone: 'Europe/Berlin' }],
			groupMembers: async () => [ANA],
			requiredSkills: async () => [],
			skillRatings: async () => [],
			hasValidIdentityDocument: async () => false
		};
		const ruleContext: IHrEmployeeRuleContext = {
			facts: async (employeeIds) =>
				employeeIds.map((employeeId) => ({
					employeeId,
					organizationDepartmentIds: [SALES],
					branchId: BERLIN,
					organizationPositionId: null,
					employeeLevelId: null,
					organizationEmploymentTypeIds: [],
					tenureMonths: 12,
					kind: EmployeeKindEnum.HUMAN,
					countryCode: 'DE'
				}))
		};
		const signatures: IHrSignatures = {
			request: async ({ signers, ...input }) => ({
				...input,
				status: SignatureRequestStatusEnum.PENDING,
				signers: []
			}),
			find: async () => [],
			cancel: async () => undefined
		};
		const settlementSource: IFinalSettlementSource = {
			key: 'unpaid-claims',
			labelKey: 'CLAIMS',
			collect: async () => [
				{
					direction: FinalSettlementLineDirectionEnum.PAYABLE,
					sourceType: 'expense_claim',
					sourceId: RECORD,
					description: 'Travel, January',
					amount: '120.00',
					currency: 'EUR'
				}
			]
		};
		const block: IHrOverviewBlockSource = {
			key: 'claims',
			labelKey: 'CLAIMS',
			order: 60,
			load: async () => ({ open: 1 })
		};

		await expect(approvers.resolve(ANA, HrApproverKindEnum.EXPENSES, SCOPE)).resolves.toEqual({
			approverEmployeeId: BO,
			rule: 'REPORTING_LINE'
		});
		await expect(approvers.resolve(BO, HrApproverKindEnum.EXPENSES, SCOPE)).resolves.toBeNull();
		await expect(activeCheck.check(ANA, { from: '2027-02-01' }, SCOPE)).resolves.toEqual({
			active: false,
			refuse: false
		});
		await expect(directory.findByExternalId('PAYROLL_PROVIDER', '4711', SCOPE.tenantId)).resolves.toEqual({
			employeeId: ANA,
			organizationId: SCOPE.organizationId
		});
		await expect(ruleContext.facts([ANA], '2027-02-01', SCOPE)).resolves.toHaveLength(1);
		await expect(
			signatures.request(
				{
					recordType: 'recruitment_offer',
					recordId: RECORD,
					fileId: RECORD,
					title: 'Offer',
					signers: [{ signerType: SignerTypeEnum.CANDIDATE, signerRef: RECORD, name: 'Kim Example' }]
				},
				SCOPE
			)
		).resolves.toMatchObject({ status: 'PENDING', title: 'Offer' });
		await expect(settlementSource.collect(ANA, '2027-03-31', SCOPE)).resolves.toHaveLength(1);
		await expect(block.load(ANA, { from: '2027-01-01', to: '2027-12-31' }, SCOPE)).resolves.toEqual({ open: 1 });
	});
});
