import {
	AttendanceExceptionKindEnum,
	AttendanceSourceEnum,
	CheckInChannelEnum,
	IAttendanceSettings,
	LocationProofModeEnum,
	ManualTimeModeEnum,
	PresenceVisibilityEnum
} from '@gauzy/contracts';
import { PluginSettingContribution } from '@gauzy/plugin';

/** The organization settings the plugin reads, by the name each has in {@link IAttendanceSettings}. */
export const AttendanceSettingKeys = {
	sources: 'attendance.sources',
	manualTimeMode: 'attendance.manualTimeMode',
	dayBoundaryHour: 'attendance.dayBoundaryHour',
	defaultStart: 'attendance.defaultStart',
	defaultEnd: 'attendance.defaultEnd',
	defaultBreakMinutes: 'attendance.defaultBreakMinutes',
	fullDayMinutes: 'attendance.fullDayMinutes',
	halfDayMinutes: 'attendance.halfDayMinutes',
	absentDelayDays: 'attendance.absentDelayDays',
	channels: 'attendance.channels',
	locationMode: 'attendance.locationMode',
	keepCoordinates: 'attendance.keepCoordinates',
	coordinateRetentionDays: 'attendance.coordinateRetentionDays',
	deviceMaxWaitMinutes: 'attendance.deviceMaxWaitMinutes',
	offlineMaxAgeDays: 'attendance.offlineMaxAgeDays',
	conflictToleranceMinutes: 'attendance.conflictToleranceMinutes',
	exceptionRules: 'attendance.exceptionRules',
	escalationHours: 'attendance.escalationHours',
	presenceVisibility: 'attendance.presenceVisibility',
	reminderMinutes: 'attendance.reminderMinutes',
	allowSeveralShiftsPerDay: 'attendance.allowSeveralShiftsPerDay'
} as const satisfies Record<keyof IAttendanceSettings, string>;

/** The rules a branch overrides, by branch id: any of the settings above under its own name. */
export const ATTENDANCE_BRANCH_OVERRIDES_KEY = 'attendance.branchOverrides';

/** The rules of an organization that has set none. */
export const ATTENDANCE_SETTING_DEFAULTS: Readonly<IAttendanceSettings> = {
	sources: Object.values(AttendanceSourceEnum),
	manualTimeMode: ManualTimeModeEnum.COUNT_AND_FLAG,
	dayBoundaryHour: 0,
	defaultStart: null,
	defaultEnd: null,
	defaultBreakMinutes: 0,
	fullDayMinutes: null,
	halfDayMinutes: null,
	absentDelayDays: 0,
	channels: [
		CheckInChannelEnum.WEB,
		CheckInChannelEnum.PHONE,
		CheckInChannelEnum.KIOSK,
		CheckInChannelEnum.DEVICE,
		CheckInChannelEnum.TIMER
	],
	locationMode: LocationProofModeEnum.OFF,
	keepCoordinates: false,
	coordinateRetentionDays: 30,
	deviceMaxWaitMinutes: 24 * 60,
	offlineMaxAgeDays: 7,
	conflictToleranceMinutes: 30,
	exceptionRules: { raise: Object.values(AttendanceExceptionKindEnum), autoAccept: [] },
	escalationHours: 24,
	presenceVisibility: PresenceVisibilityEnum.MANAGERS,
	reminderMinutes: { checkIn: 0, checkOut: 0 },
	allowSeveralShiftsPerDay: false
};

/** How each setting is stored, and what it does. */
const DECLARATIONS: Record<keyof IAttendanceSettings, Pick<PluginSettingContribution, 'type' | 'description'>> = {
	sources: { type: 'string[]', description: 'What builds attendance: check-ins, tracked time, requests, calendar.' },
	manualTimeMode: {
		type: 'string',
		description: 'How time added by hand counts: counted, counted and flagged, or not.'
	},
	dayBoundaryHour: { type: 'number', description: 'The hour a day without a shift starts at, from 0 to 23.' },
	defaultStart: {
		type: 'string',
		description: 'Start of the expected day without a shift, HH:mm; empty expects none.'
	},
	defaultEnd: { type: 'string', description: 'End of the expected day without a shift, HH:mm; empty expects none.' },
	defaultBreakMinutes: {
		type: 'number',
		description: 'Unpaid break of the expected day without a shift, in minutes.'
	},
	fullDayMinutes: {
		type: 'number',
		description: "Worked minutes that make a full day; empty follows the organization's standard hours per day."
	},
	halfDayMinutes: {
		type: 'number',
		description: 'Worked minutes that make half a day; empty is half of the full day.'
	},
	absentDelayDays: { type: 'number', description: 'Days a closed day without any signal waits before it is absent.' },
	channels: { type: 'string[]', description: 'Where employees may check in: web, phone, kiosk, device, timer.' },
	locationMode: {
		type: 'string',
		description: 'What a check-in outside the work location does: nothing, a flag, or a refusal.'
	},
	keepCoordinates: {
		type: 'boolean',
		description: 'Keep the raw coordinates of check-ins; otherwise only distance, and inside or outside.'
	},
	coordinateRetentionDays: { type: 'number', description: 'Days raw coordinates are kept, 180 at most.' },
	deviceMaxWaitMinutes: {
		type: 'number',
		description: 'How long an open day waits for a device that does not report, in minutes.'
	},
	offlineMaxAgeDays: { type: 'number', description: 'How old a check-in queued while offline may be, in days.' },
	conflictToleranceMinutes: {
		type: 'number',
		description: 'How far check-ins and tracked time may differ before they disagree, in minutes.'
	},
	exceptionRules: { type: 'json', description: 'Which exceptions are raised, and which are accepted on their own.' },
	escalationHours: { type: 'number', description: 'Hours an exception waits for the employee before the approver.' },
	presenceVisibility: { type: 'string', description: 'Who sees the presence board: managers, or colleagues too.' },
	reminderMinutes: {
		type: 'json',
		description: 'Minutes after the late grace, and after the check-out window, a reminder goes out.'
	},
	allowSeveralShiftsPerDay: { type: 'boolean', description: 'Let an employee have more than one shift on a date.' }
};

const SETTING_NAMES = Object.keys(AttendanceSettingKeys) as Array<keyof IAttendanceSettings>;

/**
 * The settings this plugin declares, resolved per organization. They are read only while `FEATURE_ATTENDANCE` is on;
 * none of them changes how the timer, timesheets or time reports work.
 */
export const ATTENDANCE_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	...SETTING_NAMES.map((name): PluginSettingContribution => ({
		key: AttendanceSettingKeys[name],
		...DECLARATIONS[name],
		default: ATTENDANCE_SETTING_DEFAULTS[name],
		scope: 'ORGANIZATION'
	})),
	{
		key: ATTENDANCE_BRANCH_OVERRIDES_KEY,
		type: 'json',
		default: {},
		scope: 'ORGANIZATION',
		description: 'The attendance rules a branch sets differently, by branch.'
	}
];
