import { createHash } from 'crypto';

/** The longest node name the ledger, the console's heartbeat and its run requests hold. */
export const SCHEDULER_NODE_ID_MAX_LENGTH = 128;

/**
 * This instance, as far as the process can name itself: its host and its process id.
 *
 * The runner records it on every attempt it opens, so a process that reports on itself elsewhere (a heartbeat, the
 * request it took) names itself with the same value and its rows can be matched with its runs. A host name too long
 * for the columns is cut short, never the process id, so two processes on one host keep two names, and no column
 * has to cut the value again. A host name cut short keeps a digest of the whole name, so two long names that differ
 * only past the cut stay two names.
 *
 * @returns `<host>:<pid>`, at most {@link SCHEDULER_NODE_ID_MAX_LENGTH} characters.
 */
export function schedulerNodeId(): string {
	const host = process.env['HOSTNAME'] ?? process.env['COMPUTERNAME'] ?? 'unknown-host';
	const pid = `:${process.pid}`;
	if (host.length + pid.length <= SCHEDULER_NODE_ID_MAX_LENGTH) {
		return `${host}${pid}`;
	}
	const digest = `~${createHash('sha256').update(host).digest('hex').slice(0, 12)}`;
	return `${host.slice(0, SCHEDULER_NODE_ID_MAX_LENGTH - pid.length - digest.length)}${digest}${pid}`;
}
