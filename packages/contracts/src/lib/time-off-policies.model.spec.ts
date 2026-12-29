import * as contracts from '../index';
import { ActorTypeEnum } from './base-entity.model';
import {
	AccrualDayEnum,
	AccrualRoundingEnum,
	CalendarTargetEnum,
	CompensatoryClaimDaySourceEnum,
	CompensatoryClaimStatusEnum,
	DayPortionEnum,
	EncashmentRateSourceEnum,
	EncashmentStatusEnum,
	EntitlementPeriodEnum,
	HolidayKindEnum,
	ITimeOffBalanceMove,
	ITimeOffChargeCalculator,
	ITimeOffCompensatoryIntake,
	ITimeOffDuration,
	ITimeOffEventPayloads,
	ITimeOffLedgerEntry,
	ITimeOffLedgerWriter,
	ITimeOffRequestDraft,
	ITimeOffRequestEvent,
	ITimeOffRequestPreview,
	ITimeOffRequestRules,
	ITimeOffScope,
	ITimeOffWorkingCalendar,
	LedgerEntryKindEnum,
	TIME_OFF_EVENT_NAMES,
	TimeOffAccrualLineSourceEnum,
	TimeOffAccrualLineStatusEnum,
	TimeOffAssignmentSourceEnum,
	TimeOffErrorCode,
	TimeOffEventName,
	TimeOffUnitEnum,
	WorkingDayKindEnum
} from './time-off-policies.model';

const SCOPE: ITimeOffScope = {
	tenantId: '97a00000-0000-4000-8000-000000000001',
	organizationId: '97a00000-0000-4000-8000-000000000002'
};
const ANA = '97a00000-0000-4000-8000-000000000003';
const VACATION = '97a00000-0000-4000-8000-000000000004';
const BALANCE = '97a00000-0000-4000-8000-000000000005';
const RECORD = '97a00000-0000-4000-8000-000000000006';

/** Friday afternoon and Monday. */
const DURATION: ITimeOffDuration = {
	unit: TimeOffUnitEnum.DAYS,
	total: 1.5,
	periods: [{ periodStart: '2027-01-01', periodEnd: '2027-12-31', year: 2027, amount: 1.5 }],
	days: [
		{
			date: '2027-06-04',
			kind: WorkingDayKindEnum.WORKING_DAY,
			workingDay: 1,
			calendarId: null,
			portion: DayPortionEnum.SECOND_HALF,
			hours: 4,
			amount: 0.5
		},
		{
			date: '2027-06-07',
			kind: WorkingDayKindEnum.WORKING_DAY,
			workingDay: 1,
			calendarId: null,
			portion: DayPortionEnum.FULL,
			hours: 8,
			amount: 1
		}
	]
};

const REQUEST_EVENT: ITimeOffRequestEvent = {
	timeOffRequestId: RECORD,
	policyId: VACATION,
	unit: TimeOffUnitEnum.DAYS,
	payFraction: 1,
	employees: [
		{
			employeeId: ANA,
			days: DURATION.days.map(({ date, portion, amount }) => ({ date, portion, amount })),
			periods: DURATION.periods
		}
	]
};

/** One payload per event: a name without a payload, or a payload of the wrong shape, does not compile. */
const SAMPLE_EVENTS: { [Name in TimeOffEventName]: ITimeOffEventPayloads[Name] } = {
	'time_off.request.submitted': REQUEST_EVENT,
	'time_off.request.approved': REQUEST_EVENT,
	'time_off.request.denied': REQUEST_EVENT,
	'time_off.request.withdrawn': REQUEST_EVENT,
	'time_off.request.shortened': REQUEST_EVENT,
	'time_off.balance.changed': {
		balanceId: BALANCE,
		employeeId: ANA,
		policyId: VACATION,
		ledgerEntryId: RECORD,
		kind: LedgerEntryKindEnum.TAKEN,
		amount: -1.5
	},
	'time_off.accrual.run_completed': {
		run: 'accrual',
		jobExecutionId: RECORD,
		operationId: null,
		granted: 12,
		skipped: 1,
		failed: 0
	},
	'document.time_off_encashment.confirmed': {
		encashmentId: RECORD,
		employeeId: ANA,
		policyId: VACATION,
		days: 3,
		amount: '600.00',
		currency: 'EUR'
	},
	'document.time_off_encashment.cancelled': {
		encashmentId: RECORD,
		employeeId: ANA,
		policyId: VACATION,
		days: 3,
		amount: '600.00',
		currency: 'EUR'
	},
	'time_off.compensatory.granted': {
		claimId: null,
		employeeId: ANA,
		policyId: VACATION,
		ledgerEntryId: RECORD,
		daysGranted: 0.75,
		expiresOn: '2027-12-31'
	},
	'time_off.calendar.changed': { calendarId: RECORD, range: { from: '2027-01-01', to: '2027-12-31' } }
};

/** The widths of the columns that store the values of an enum. */
const STORED_ENUMS: Array<[string, Record<string, string>, number]> = [
	['time_off_ledger_entry.kind', LedgerEntryKindEnum, 24],
	['time_off_ledger_entry.actorType', ActorTypeEnum, 8],
	['time_off_policy_assignment.source', TimeOffAssignmentSourceEnum, 8],
	['time_off_accrual_line.status', TimeOffAccrualLineStatusEnum, 12],
	['time_off_accrual_line.source', TimeOffAccrualLineSourceEnum, 12],
	['time_off_policy.unit', TimeOffUnitEnum, 8],
	['time_off_policy.entitlementPeriod', EntitlementPeriodEnum, 16],
	['time_off_policy.accrualDay', AccrualDayEnum, 16],
	['time_off_policy.accrualRounding', AccrualRoundingEnum, 8],
	['time_off_request.startPortion', DayPortionEnum, 12],
	['holiday_calendar_day.kind', HolidayKindEnum, 12],
	['holiday_calendar_assignment.targetType', CalendarTargetEnum, 16],
	['time_off_encashment.status', EncashmentStatusEnum, 16],
	['time_off_encashment.rateSource', EncashmentRateSourceEnum, 16],
	['compensatory_claim.status', CompensatoryClaimStatusEnum, 16],
	['compensatory_claim_day.source', CompensatoryClaimDaySourceEnum, 16]
];

describe('time-off policies contracts', () => {
	it('stores every enum value under its own name, except the platform actor types', () => {
		const renamed = STORED_ENUMS.filter(([, values]) => values !== ActorTypeEnum).flatMap(([column, values]) =>
			Object.entries(values)
				.filter(([key, value]) => key !== value)
				.map(([key]) => `${column}: ${key}`)
		);

		expect(renamed).toEqual([]);
	});

	it('keeps every stored value inside the column it is kept in', () => {
		const tooWide = STORED_ENUMS.flatMap(([column, values, width]) =>
			Object.values(values)
				.filter((value) => value.length > width)
				.map((value) => `${column}: ${value}`)
		);

		expect(tooWide).toEqual([]);
	});

	it('gives every event one payload, named time_off.* or as the document that is confirmed', () => {
		const names = Object.values(TIME_OFF_EVENT_NAMES);

		expect(Object.keys(SAMPLE_EVENTS).sort()).toEqual([...names].sort());
		for (const name of names) {
			expect(name).toMatch(/^(time_off(\.[a-z_]+){2}|document\.time_off_encashment\.[a-z]+)$/);
		}
	});

	it('answers a refusal with a code of its own, named after the rule', () => {
		const codes = Object.entries(TimeOffErrorCode);

		expect(new Set(codes.map(([, code]) => code)).size).toBe(codes.length);
		for (const [key, code] of codes) {
			expect(code).toBe(`TIME_OFF_${key}`);
		}
		expect(TimeOffErrorCode.HALF_DAY_ON_HOLIDAY).toBe('TIME_OFF_HALF_DAY_ON_HOLIDAY');
	});

	it('exports one distinct injection token per hook and port, named as itself', () => {
		const tokens = [
			'TIME_OFF_CHARGE_CALCULATOR',
			'TIME_OFF_LEDGER_WRITER',
			'TIME_OFF_REQUEST_RULES',
			'TIME_OFF_WORKING_CALENDAR',
			'TIME_OFF_PAYROLL_FEED',
			'TIME_OFF_AVAILABILITY',
			'TIME_OFF_COMPENSATORY_INTAKE',
			'TIME_OFF_APPROVALS',
			'TIME_OFF_PAY_PERIOD_LOCK',
			'TIME_OFF_DAILY_RATE',
			'TIME_OFF_ATTENDANCE',
			'TIME_OFF_HOLIDAY_SOURCE'
		];

		for (const token of tokens) {
			expect((contracts as Record<string, unknown>)[token]).toBe(token);
		}
	});

	it('describes a movement, the entry it becomes and its reversal', () => {
		const taken: ITimeOffBalanceMove = {
			balanceId: BALANCE,
			employeeId: ANA,
			policyId: VACATION,
			kind: LedgerEntryKindEnum.TAKEN,
			amount: -1.5,
			effectiveDate: '2027-06-04',
			sourceType: 'time_off_request',
			sourceId: RECORD,
			actorType: ActorTypeEnum.User,
			idempotencyKey: `take:${BALANCE}:${RECORD}`
		};
		const entry: ITimeOffLedgerEntry = { ...SCOPE, id: RECORD, ...taken };
		const returned: ITimeOffBalanceMove = {
			...taken,
			kind: LedgerEntryKindEnum.RETURNED,
			amount: -taken.amount,
			reversalOfId: entry.id,
			idempotencyKey: `return:${BALANCE}:${RECORD}`
		};

		expect(entry.amount + returned.amount).toBe(0);
	});

	it('describes a preview that refuses and warns with codes', () => {
		const preview: ITimeOffRequestPreview = {
			employeeId: ANA,
			duration: DURATION,
			balances: DURATION.periods.map((period) => ({
				...period,
				balanceId: BALANCE,
				available: 1,
				availableAfter: -0.5
			})),
			approverEmployeeId: null,
			refusals: [
				{ code: TimeOffErrorCode.INSUFFICIENT_BALANCE, message: 'Not enough days.', values: { shortfall: 0.5 } }
			],
			warnings: [{ code: TimeOffErrorCode.OVERLAP, message: 'Another request.', date: '2027-06-04' }],
			collisions: [{ recordType: 'task', recordId: RECORD, title: 'Release', date: '2027-06-07' }]
		};

		expect(preview.duration.days.reduce((sum, day) => sum + day.amount, 0)).toBe(preview.duration.total);
	});

	it('lets a feature provide each hook and port with plain objects', async () => {
		const draft: ITimeOffRequestDraft = {
			policyId: VACATION,
			employeeIds: [ANA],
			start: '2027-06-04',
			end: '2027-06-07',
			startPortion: DayPortionEnum.SECOND_HALF
		};
		const calculator: ITimeOffChargeCalculator = {
			charge: async (request) =>
				request.employeeIds.flatMap((employeeId) =>
					DURATION.periods.map((period) => ({ ...period, employeeId }))
				)
		};
		const writer: ITimeOffLedgerWriter = { write: async () => false };
		const rules: ITimeOffRequestRules = { check: async () => null };
		const calendar: ITimeOffWorkingCalendar = {
			days: async () => DURATION.days,
			countWorkingDays: async () => 2
		};
		const credited = new Set<string>();
		const intake: ITimeOffCompensatoryIntake = {
			credit: async ({ employeeId, workDate }) => {
				const key = `${employeeId}:${workDate}`;
				if (credited.has(key)) {
					return null;
				}
				credited.add(key);
				return { ledgerEntryId: RECORD };
			}
		};
		const overtime = { employeeId: ANA, workDate: '2027-06-05', hours: 6, sourceKey: 'statement:1' };

		await expect(calculator.charge(draft, SCOPE, null)).resolves.toEqual([
			{ employeeId: ANA, periodStart: '2027-01-01', periodEnd: '2027-12-31', year: 2027, amount: 1.5 }
		]);
		await expect(writer.write([], SCOPE, null)).resolves.toBe(false);
		await expect(rules.check(draft, 'create', SCOPE, null)).resolves.toBeNull();
		await expect(
			calendar.countWorkingDays({ employeeId: ANA }, { from: '2027-06-04', to: '2027-06-07' }, SCOPE)
		).resolves.toBe(2);
		await expect(intake.credit(overtime, SCOPE)).resolves.toEqual({ ledgerEntryId: RECORD });
		await expect(intake.credit(overtime, SCOPE)).resolves.toBeNull();
	});
});
