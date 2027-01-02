import { Injectable } from '@angular/core';
import { fromEvent, map, Observable, share } from 'rxjs';

/** A list is read again in the background at most this often. */
export const LIST_REFRESH_INTERVAL = 30 * 1000;

/**
 * When a list of the timer (its projects, its tasks, the Tasks tab) is read again in the background: when it opens or
 * the window gains focus, at most once every 30 seconds. Asked for sooner than that after a read, it is read once the
 * 30 seconds are over, so what was created in the web since still shows within 30 seconds of opening the list. Nothing
 * is read offline, and a read that fails changes nothing.
 */
export class ListRefresh {
	private lastRead = Number.NEGATIVE_INFINITY;
	private reading: Promise<void> | null = null;
	private due: ReturnType<typeof setTimeout> | null = null;

	constructor(
		private readonly read: () => Promise<void>,
		private readonly isOffline: () => boolean,
		private readonly now: () => number = () => Date.now()
	) {}

	/** The list is being read for another reason: its first page, a search, another project. */
	public wasRead(): void {
		this.lastRead = this.now();
	}

	/** The list opened, or the window gained focus. */
	public request(): void {
		if (this.isOffline()) {
			return;
		}
		const elapsed = this.now() - this.lastRead;
		// A clock set back makes the last read look like one of the future: the list is read then
		if (elapsed >= 0 && elapsed < LIST_REFRESH_INTERVAL) {
			this.requestIn(LIST_REFRESH_INTERVAL - elapsed);
			return;
		}
		this.cancel();
		this.wasRead();
		const reading = this.attempt().then(() => {
			if (this.reading === reading) {
				this.reading = null;
			}
		});
		this.reading = reading;
	}

	/** The list is gone: a read still due is dropped. */
	public cancel(): void {
		if (this.due !== null) {
			clearTimeout(this.due);
			this.due = null;
		}
	}

	/** Asks again after `delay`, unless that is planned already or a background read under way answers this request. */
	private requestIn(delay: number): void {
		if (this.reading || this.due !== null) {
			return;
		}
		this.due = setTimeout(() => {
			this.due = null;
			this.request();
		}, delay);
	}

	private async attempt(): Promise<void> {
		try {
			await this.read();
		} catch {
			// Nobody asked for this read: the list stays as it was, and the next request reads it again
		}
	}
}

/** Tells the lists of the timer when its window gains focus, for them to be read again in the background. */
@Injectable({ providedIn: 'root' })
export class ListRefreshService {
	public readonly focused$: Observable<void> = fromEvent(window, 'focus').pipe(
		map(() => undefined),
		share()
	);
}
