import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { ATTENDANCE_FEATURE_CONTRIBUTIONS } from './attendance.features';
import { AttendanceModule } from './attendance.module';
import { ATTENDANCE_PERMISSION_CONTRIBUTIONS } from './attendance.permissions';
import { ATTENDANCE_SETTING_CONTRIBUTIONS } from './attendance.settings';
import { ATTENDANCE_MIGRATIONS } from './database/attendance-migrations';

/**
 * Attendance: work locations and devices, check-ins, attendance days built from check-ins, tracked time, approved
 * requests and the calendar, exceptions, corrections, and overtime.
 *
 * Every installation loads it with `FEATURE_ATTENDANCE` off. The timer, time logs, timesheets, availability and
 * appointments stay as they are: the plugin reads them as sources of a day and never changes them, and nothing
 * changes for a tenant until the feature is switched on.
 */
@Plugin({
	imports: [AttendanceModule],
	migrations: ATTENDANCE_MIGRATIONS,
	permissions: ATTENDANCE_PERMISSION_CONTRIBUTIONS,
	features: ATTENDANCE_FEATURE_CONTRIBUTIONS,
	settings: ATTENDANCE_SETTING_CONTRIBUTIONS
})
export class AttendancePlugin {}
