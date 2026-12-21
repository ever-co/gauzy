/** When its window gains focus, the timer reads its organization's tracking settings again at most this often. */
export const FOCUS_REFRESH_INTERVAL = 60 * 1000;

/** While it runs, the timer reads its organization's tracking settings again this often. */
export const RUNNING_REFRESH_INTERVAL = 5 * 60 * 1000;

/** A start waits at most this long for the settings it reads first; past that, the settings read before apply. */
export const START_READ_LIMIT = 5 * 1000;

/**
 * Waits for a read for at most `limit` milliseconds. The read goes on past it, and what it reads then still applies.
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
		this.readSettings().catch(() => undefined);
	}
}
