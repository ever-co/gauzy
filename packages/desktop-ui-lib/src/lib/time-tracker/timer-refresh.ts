/** When its window gains focus, the timer reads its organization's tracking settings again at most this often. */
export const FOCUS_REFRESH_INTERVAL = 60 * 1000;

/** While it runs, the timer reads its organization's tracking settings again this often. */
export const RUNNING_REFRESH_INTERVAL = 5 * 60 * 1000;

/** A start waits at most this long for the settings it reads first; past that, the settings read before apply. */
export const START_READ_LIMIT = 5 * 1000;

/**
 * Waits for a read for at most `limit` milliseconds. The read is not stopped: a read such as the timer's
 * `setTimerDetails` applies what it read when it ends (unless a later read applied first, `SettingsReads`).
 */
export async function readWithin(read: Promise<void>, limit = START_READ_LIMIT): Promise<void> {
	let timeout: ReturnType<typeof setTimeout> | undefined;
	const elapsed = new Promise<void>((resolve) => (timeout = setTimeout(resolve, limit)));
	try {
		await Promise.race([read.catch(() => undefined), elapsed]);
	} finally {
		clearTimeout(timeout);
	}
}

/**
 * When the desktop timer reads its organization's tracking settings again, past the cache, so a change made in the
 * web reaches it: when its window gains focus (at most once a minute) and every 5 minutes while it runs, so a change
 * reaches a running timer within 5 minutes. A setting read while the timer runs applies to its next start or next
 * slot and never stops it. A read that fails (offline, for one) leaves the settings read before.
 */
export class TimerRefresh {
	private lastFocusRead = Number.NEGATIVE_INFINITY;
	private running: ReturnType<typeof setInterval> | null = null;

	constructor(
		private readonly readSettings: () => Promise<void>,
		private readonly now: () => number = () => Date.now()
	) {}

	/** The window gained focus. */
	public focused(): void {
		const now = this.now();
		if (now - this.lastFocusRead < FOCUS_REFRESH_INTERVAL) {
			return;
		}
		this.lastFocusRead = now;
		this.read();
	}

	/** The timer started: its settings are read again every 5 minutes until it stops. */
	public started(): void {
		this.stopped();
		this.running = setInterval(() => this.read(), RUNNING_REFRESH_INTERVAL);
	}

	/** The timer stopped, or its window is closing. */
	public stopped(): void {
		if (this.running !== null) {
			clearInterval(this.running);
			this.running = null;
		}
	}

	private read(): void {
		// A failed read keeps the settings read before; nothing here may stop or slow the timer
		try {
			this.readSettings().catch(() => undefined);
		} catch {
			// The read failed before it returned its promise
		}
	}
}

/**
 * Orders the timer's reads of its tracking settings, which may overlap (a start, a focus, the running refresh): a read
 * applies only if no read started after it has applied already, and the organization is still the one it was read
 * for. A read that an organization switch overtook would apply the previous organization's settings.
 */
export class SettingsReads {
	private _started = 0;
	private _applied = 0;
	private _appliedFor: string | null = null;

	/**
	 * Whether the settings applied last were read for this organization. The stored user is older than them then: a
	 * read applies the settings without updating it.
	 */
	public appliedFor(organizationId: string): boolean {
		return this._appliedFor !== null && this._appliedFor === organizationId;
	}

	/**
	 * Starts a read for the current organization. The check it returns says, once the read is done, whether what it
	 * read may be applied, and counts it as applied when it may.
	 */
	public begin(organizationId: () => string): () => boolean {
		const read = ++this._started;
		const readFor = organizationId();
		return () => {
			if (read < this._applied || organizationId() !== readFor) {
				return false;
			}
			this._applied = read;
			this._appliedFor = readFor;
			return true;
		};
	}
}

/**
 * Reads the user with the organization's tracking settings, for the timer to apply. When the server fails or cannot
 * be reached, it gives the stored user, unless the settings applied before are to be kept (`keepApplied`: a fresh
 * read, or any read once settings were applied): it gives nothing then, and those settings stay, since the stored
 * user may be older than them. That is asked when the read fails, not when it starts: a read applied meanwhile counts.
 */
export async function readTimerSettings<T>(
	read: () => Promise<T>,
	stored: () => T,
	options: { keepApplied?: () => boolean; offline: boolean; failed?: (error: unknown) => void }
): Promise<T | null> {
	const fallback = () => (options.keepApplied?.() ? null : stored());
	if (options.offline) {
		return fallback();
	}
	try {
		return await read();
	} catch (error) {
		options.failed?.(error);
		return fallback();
	}
}

/**
 * The weekly limit a settings read gives the timer: the employee's limit in hours, or no limit (`Infinity`) when the
 * read has none (empty, or 0, which the timer has always shown as no limit), so a limit cleared in the web is cleared
 * here too. `null` when the read does not carry the field at all, which leaves the limit as it was.
 */
export function weeklyLimitOf(employee: { reWeeklyLimit?: number | null } | null | undefined): number | null {
	if (!employee || !('reWeeklyLimit' in employee)) {
		return null;
	}
	return employee.reWeeklyLimit > 0 ? employee.reWeeklyLimit : Infinity;
}

/**
 * Whether the week's worked time is over the weekly limit.
 *
 * @param weekSeconds The time worked this week, in seconds.
 * @param limitHours The weekly limit in hours; `Infinity` for no limit.
 */
export function isOverWeeklyLimit(weekSeconds: number, limitHours: number): boolean {
	return weekSeconds > limitHours * 3600;
}
