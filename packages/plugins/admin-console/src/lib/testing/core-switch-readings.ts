/**
 * The functions `@gauzy/core` reads the switches of its own code paths with, for the specs of the deployment switches
 * route, whose `@gauzy/core` barrel would boot the whole application graph. The guards of the task trash, the task views
 * and the user API tokens come along, so a spec can ask the code path itself.
 *
 * Spread into a mock as `jest.mock('@gauzy/core', () => ({ ...jest.requireActual('../testing/core-switch-readings').coreSwitchReadings(), ... }))`.
 */
export function coreSwitchReadings(): Record<string, unknown> {
	return {
		...jest.requireActual('@gauzy/core/src/lib/tasks/task-trash-enabled'),
		...jest.requireActual('@gauzy/core/src/lib/tasks/task-views-enabled'),
		...jest.requireActual('@gauzy/core/src/lib/auth/user-api-token/user-api-token.utils'),
		...jest.requireActual('@gauzy/core/src/lib/auth/user-api-token/user-api-tokens-enabled.guard'),
		...jest.requireActual('@gauzy/core/src/lib/embed/embed.utils'),
		...jest.requireActual('@gauzy/core/src/lib/time-tracking/timer-reminder/timer-reminder-enabled'),
		...jest.requireActual(
			'@gauzy/core/src/lib/employee-appointment/meeting-notifications/meeting-reminder-enabled'
		),
		...jest.requireActual('@gauzy/core/src/lib/tasks/due-reminder/task-due-reminder-enabled'),
		...jest.requireActual('@gauzy/core/src/lib/entity-subscription/fan-out/fan-out-enabled'),
		...jest.requireActual('@gauzy/core/src/lib/api-call-log/api-call-log.settings')
	};
}
