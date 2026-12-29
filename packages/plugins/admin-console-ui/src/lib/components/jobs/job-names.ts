import { JobExecutionStatus, JobTrigger } from '@gauzy/contracts';

/** The translation key of an attempt's outcome. */
export function runStatusKey(status: JobExecutionStatus): string {
	return `ADMIN_CONSOLE.RUN_STATUS.${status}`;
}

/** The translation key of what started an attempt. */
export function runTriggerKey(trigger: JobTrigger): string {
	return `ADMIN_CONSOLE.RUN_TRIGGER.${trigger}`;
}
