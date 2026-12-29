import * as contracts from '../index';
import { AttendanceHalfStatusEnum } from './attendance.model';
import {
	IResolvedShift,
	IRosterProposalReadyEvent,
	IShiftAssignmentEvent,
	IShiftsAttendanceActuals,
	IShiftsCoverage,
	IShiftsDemandSource,
	IShiftsEventPayloads,
	IShiftsSchedule,
	IShiftTemplateInput,
	RosterActionKindEnum,
	SHIFTS_EVENT_NAMES,
	SHIFT_LIMITS,
	ShiftAssignmentSourceEnum,
	ShiftErrorCode,
	ShiftPairingEnum,
	ShiftRequestStateEnum,
	ShiftSummingEnum,
	ShiftTradeKindEnum,
	ShiftTradeStateEnum,
	ShiftsEventName,
	WorkingTimeRuleKindEnum
} from './shifts.model';

const ANA = 'employee-ana';
const BO = 'employee-bo';
const RECORD = 'record-1';
const NIGHT = 'template-night';
const DEPOT = 'location-depot';
const SCOPE = { tenantId: 'tenant-1', organizationId: 'organization-1' };

const ASSIGNMENT_EVENT: IShiftAssignmentEvent = {
	assignmentId: RECORD,
	employeeId: ANA,
	templateId: NIGHT,
	startDate: '2027-02-01',
	endDate: null,
	locationId: DEPOT
};

/** One payload per event: a name without its payload, or with another one, does not compile. */
const SAMPLE_EVENTS: { [Name in ShiftsEventName]: IShiftsEventPayloads[Name] } = {
	'shifts.assignment.published': ASSIGNMENT_EVENT,
	'shifts.assignment.changed': ASSIGNMENT_EVENT,
	'shifts.assignment.removed': ASSIGNMENT_EVENT,
	'shifts.roster.published': {
		from: '2027-02-01',
		to: '2027-02-07',
		assignmentIds: [RECORD],
		employeeIds: [ANA]
	},
	'shifts.open_shift.published': {
		openShiftId: RECORD,
		templateId: NIGHT,
		date: '2027-02-06',
		locationId: DEPOT,
		headcount: 2,
		filled: 0
	},
	'shifts.open_shift.filled': {
		openShiftId: RECORD,
		templateId: NIGHT,
		date: '2027-02-06',
		locationId: DEPOT,
		headcount: 2,
		filled: 2
	},
	'shifts.trade.proposed': {
		tradeId: RECORD,
		kind: ShiftTradeKindEnum.SWAP,
		state: ShiftTradeStateEnum.PROPOSED,
		fromEmployeeId: ANA,
		toEmployeeId: BO,
		openShiftId: null
	},
	'shifts.trade.decided': {
		tradeId: RECORD,
		kind: ShiftTradeKindEnum.PICKUP,
		state: ShiftTradeStateEnum.APPROVED,
		fromEmployeeId: null,
		toEmployeeId: BO,
		openShiftId: RECORD
	},
	'shifts.request.decided': {
		requestId: RECORD,
		employeeId: ANA,
		state: ShiftRequestStateEnum.APPROVED,
		fromDate: '2027-02-01',
		toDate: '2027-02-05'
	},
	'shifts.proposal.ready': {
		proposalId: RECORD,
		from: '2027-02-08',
		to: '2027-02-14',
		locationIds: [DEPOT],
		requestedById: null
	} satisfies IRosterProposalReadyEvent
};

const NIGHT_SHIFT: IResolvedShift = {
	employeeId: ANA,
	date: '2027-02-01',
	templateId: NIGHT,
	templateVersionId: 'version-1',
	templateName: 'Night',
	assignmentId: RECORD,
	startsAt: new Date('2027-02-01T21:00:00.000Z'),
	endsAt: new Date('2027-02-02T05:00:00.000Z'),
	windowStartsAt: new Date('2027-02-01T20:00:00.000Z'),
	windowEndsAt: new Date('2027-02-02T07:00:00.000Z'),
	timeZone: 'Europe/Berlin',
	locationId: DEPOT,
	overtimeTypeId: null,
	directionRequired: false,
	unpaidBreakMinutes: 30,
	lateGraceMinutes: 10,
	earlyGraceMinutes: 10,
	pairing: ShiftPairingEnum.BY_DIRECTION,
	summing: ShiftSummingEnum.PAIRS,
	overtimeAllowed: true,
	nightStart: '22:00',
	nightEnd: '06:00',
	holidayProcessing: true
};

describe('Shift contracts', () => {
	it('fits every stored kind of rule and of roster action in the width of its column', () => {
		expect(Object.values(WorkingTimeRuleKindEnum).filter((value) => value.length > 32)).toEqual([]);
		expect(Object.values(RosterActionKindEnum).filter((value) => value.length > 16)).toEqual([]);
	});

	it('gives every event one payload, named shifts.<record>.<what happened>', () => {
		const names = Object.values(SHIFTS_EVENT_NAMES);

		expect(Object.keys(SAMPLE_EVENTS).sort()).toEqual([...names].sort());
		for (const name of names) {
			expect(name).toMatch(/^shifts\.[a-z_]+\.[a-z]+$/);
		}
	});

	it('answers a refusal with a code that names itself', () => {
		for (const [key, code] of Object.entries(ShiftErrorCode)) {
			expect(code).toBe(key);
			expect(code).toMatch(/^SHIFT_[A-Z_]+$/);
		}
	});

	it('repeats a pattern over 1 to 8 weeks and keeps a shift below a day', () => {
		expect([SHIFT_LIMITS.minPatternWeeks, SHIFT_LIMITS.maxPatternWeeks]).toEqual([1, 8]);
		expect(SHIFT_LIMITS.maxShiftMinutes).toBe(1440);
	});

	it('names what created an assignment, a remote or off-site request included', () => {
		expect(Object.values(ShiftAssignmentSourceEnum)).toContain('ATTENDANCE_REQUEST');
	});

	it('exports one distinct injection token per port, named as itself', () => {
		const tokens = [
			'SHIFTS_SCHEDULE',
			'SHIFTS_COVERAGE',
			'SHIFTS_ATTENDANCE_ACTUALS',
			'SHIFTS_LOCATIONS',
			'SHIFTS_APPROVALS',
			'SHIFTS_LABOUR_COST',
			'SHIFTS_DEMAND_SOURCE'
		];

		for (const token of tokens) {
			expect((contracts as Record<string, unknown>)[token]).toBe(token);
		}
	});

	it('describes a new template by its name, its code and the times of its first version', () => {
		const template: IShiftTemplateInput = {
			name: 'Night',
			code: 'N',
			version: { effectiveFrom: '2027-02-01', startTime: '22:00', endTime: '06:00' }
		};

		expect(template.version).not.toHaveProperty('pairing');
	});

	it('lets a feature provide or use each port with plain objects', async () => {
		const schedule: IShiftsSchedule = {
			resolveAt: async (employeeId, at) =>
				employeeId === ANA && at >= NIGHT_SHIFT.windowStartsAt && at <= NIGHT_SHIFT.windowEndsAt
					? NIGHT_SHIFT
					: null,
			resolveRange: async (employeeIds) => (employeeIds.includes(ANA) ? [NIGHT_SHIFT] : [])
		};
		const coverage: IShiftsCoverage = {
			headcountAfter: async (_employeeId, { from }) => [
				{
					date: from,
					locationId: DEPOT,
					skillId: null,
					slotStart: '22:00',
					slotEnd: '22:30',
					target: '2',
					headcount: 1
				}
			]
		};
		const actuals: IShiftsAttendanceActuals = {
			actuals: async () => [
				{
					employeeId: ANA,
					date: '2027-02-01',
					assignmentId: RECORD,
					firstHalf: AttendanceHalfStatusEnum.PRESENT,
					secondHalf: AttendanceHalfStatusEnum.PRESENT,
					workedMinutes: 450,
					overtimeMinutes: 0
				}
			],
			lastLinkedDates: async () => ({ [RECORD]: '2027-02-01' }),
			firstPendingDate: async () => null
		};
		const demand: IShiftsDemandSource = {
			key: 'pickings',
			labelKey: 'PICKINGS',
			demand: async (locationIds) =>
				locationIds.map((locationId) => ({
					locationId,
					skillId: null,
					date: '2027-02-08',
					slotStart: '08:00',
					headcount: '2.5',
					confidence: '0.8'
				}))
		};
		const range = { from: '2027-02-01', to: '2027-02-07' };

		await expect(schedule.resolveAt(ANA, new Date('2027-02-02T04:55:00.000Z'), SCOPE)).resolves.toMatchObject({
			date: '2027-02-01',
			assignmentId: RECORD
		});
		await expect(schedule.resolveAt(ANA, new Date('2027-02-02T12:00:00.000Z'), SCOPE)).resolves.toBeNull();
		await expect(schedule.resolveRange([BO], range, SCOPE)).resolves.toEqual([]);
		await expect(coverage.headcountAfter(ANA, range, SCOPE)).resolves.toHaveLength(1);
		await expect(actuals.lastLinkedDates([RECORD], SCOPE)).resolves.toEqual({ [RECORD]: '2027-02-01' });
		await expect(demand.demand([DEPOT], range, SCOPE)).resolves.toMatchObject([{ headcount: '2.5' }]);
	});
});
