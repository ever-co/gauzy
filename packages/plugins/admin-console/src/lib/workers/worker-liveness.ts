/** How long a process may stay silent before it reads as lost: four missed reports of its 30-second heartbeat. */
export const WORKER_LOST_AFTER_MS = 2 * 60_000;

/**
 * Whether a process is lost: silent for two minutes or more since its last report.
 *
 * @param lastSeenAt When the process last reported.
 * @param now The instant of the read.
 */
export function isWorkerLost(lastSeenAt: Date, now: Date): boolean {
	const silentMs = now.getTime() - new Date(lastSeenAt).getTime();
	return silentMs >= WORKER_LOST_AFTER_MS;
}
