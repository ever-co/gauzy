import { DestroyRef, inject, signal } from '@angular/core';
import { Observable, Subscription } from 'rxjs';
import { ReturnsRefusal, refusalOf } from './returns-refusal';

/**
 * One read of a page: its last answer, whether a request is under way, and why the last one gave none.
 *
 * While a page is read again its last answer stays on screen, so the control the keyboard is on does not vanish under
 * it. A read that starts while another is under way replaces it: a late answer never lands over a newer one.
 */
export class PageRead<T> {
	readonly answer = signal<T | null>(null);
	readonly loading = signal(false);
	readonly refusal = signal<ReturnsRefusal | null>(null);

	private request?: Subscription;

	start(source: Observable<T>, onAnswer?: (answer: T) => void): void {
		this.request?.unsubscribe();
		this.loading.set(true);
		this.request = source.subscribe({
			next: (answer) => {
				this.answer.set(answer);
				this.refusal.set(null);
				this.loading.set(false);
				onAnswer?.(answer);
			},
			error: (error: unknown) => {
				const refusal = refusalOf(error);
				// What was read before stays readable after a failure, never after the API refused it.
				if (refusal !== 'failed') this.answer.set(null);
				this.refusal.set(refusal);
				this.loading.set(false);
			}
		});
	}

	/** Drops the request under way, and with it its answer. */
	stop(): void {
		this.request?.unsubscribe();
		this.loading.set(false);
	}

	/** Forgets the last answer too: the next read is about something else. */
	clear(): void {
		this.stop();
		this.answer.set(null);
		this.refusal.set(null);
	}
}

/** A read that ends with the component it is created in. */
export function pageRead<T>(): PageRead<T> {
	const read = new PageRead<T>();
	inject(DestroyRef).onDestroy(() => read.stop());
	return read;
}
