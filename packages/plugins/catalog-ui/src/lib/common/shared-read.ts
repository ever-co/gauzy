import { catchError, Observable, shareReplay, throwError } from 'rxjs';

/** How long one read of a list serves the pages and panels that ask for it. */
const MAX_AGE_MS = 60_000;

/**
 * One read several panels share: the first that asks starts it, the others get its answer, and after a minute the next
 * one reads again. A failure is not kept, so trying again asks the API again.
 */
export class SharedRead<T> {
	private last?: { key: string; at: number; answer$: Observable<T> };

	/** @param key What the answer depends on: another key is another read. */
	get(key: string, read: () => Observable<T>): Observable<T> {
		if (this.last?.key === key && Date.now() - this.last.at <= MAX_AGE_MS) return this.last.answer$;
		const answer$ = read().pipe(
			catchError((error: unknown) => {
				if (this.last?.answer$ === answer$) this.last = undefined;
				return throwError(() => error);
			}),
			shareReplay({ bufferSize: 1, refCount: false })
		);
		this.last = { key, at: Date.now(), answer$ };
		return answer$;
	}

	/** The next one that asks reads again. */
	forget(): void {
		this.last = undefined;
	}
}
