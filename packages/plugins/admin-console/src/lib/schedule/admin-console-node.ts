import { schedulerNodeId } from '@gauzy/scheduler';

/** The token of this process's name in the console's rows: its heartbeat and the requests it takes. */
export const ADMIN_CONSOLE_NODE_ID = 'ADMIN_CONSOLE_NODE_ID';

/**
 * This process's name as the run ledger stores it on the runs it opens, so the console's rows and the process's runs
 * match. `schedulerNodeId` already fits the 128 characters the ledger, the heartbeat and the run request columns hold,
 * cutting the host name short, never the process id.
 */
export function adminConsoleNodeId(): string {
	return schedulerNodeId();
}
