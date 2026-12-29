import { DestroyRef, inject, signal } from '@angular/core';
import { concat, EMPTY, finalize, Observable, Subject, Subscription, take } from 'rxjs';
import { CatalogRefusal, errorMessageOf, refusalOf } from './catalog-refusal';

/**
 * One read of a page or a panel: its last answer, whether a request is under way, and why the last one gave none.
 *
 * While it is read again its last answer stays on screen, so the control the keyboard is on does not vanish under it.
 * A read that starts while another is under way replaces it: a late answer never lands over a newer one.
 */
export class CatalogRead<T> {
	readonly answer = signal<T | null>(null);
	readonly loading = signal(false);
	readonly refusal = signal<CatalogRefusal | null>(null);

	private request?: Subscription;

	start(source: Observable<T>): void {
		this.request?.unsubscribe();
		this.loading.set(true);
		this.request = source.subscribe({
			next: (answer) => {
				this.answer.set(answer);
				this.refusal.set(null);
				this.loading.set(false);
			},
			error: (error: unknown) => {
				const refusal = refusalOf(error);
				// What was read before stays readable after a failure, never after the API refused the person.
				if (refusal !== 'failed') this.answer.set(null);
				this.refusal.set(refusal);
				this.loading.set(false);
			}
		});
	}

	/** Shows what the API answered to a change. A read that began before it knows less, so it is dropped. */
	put(answer: T): void {
		this.stop();
		this.answer.set(answer);
		this.refusal.set(null);
	}

	/** Forgets the last answer and drops the request under way: the next read is about something else. */
	clear(): void {
		this.stop();
		this.answer.set(null);
		this.refusal.set(null);
	}

	stop(): void {
		this.request?.unsubscribe();
		this.loading.set(false);
	}
}

/** A read that ends with the component it is created in. */
export function catalogRead<T>(): CatalogRead<T> {
	const read = new CatalogRead<T>();
	inject(DestroyRef).onDestroy(() => read.stop());
	return read;
}

/**
 * The changes a page or a panel makes, one at a time: whether one is being saved, and what the API said when it
 * refused the last one. A change is not dropped with the component: what was asked for is saved, and only what would
 * follow on the page is left out.
 */
export class CatalogChange {
	readonly saving = signal(false);
	readonly refused = signal(false);
	/** The API's own words about the refusal. */
	readonly detail = signal<string | null>(null);

	private isLeft = false;
	/** Counts what the panel was about: a change begun for something else says nothing about what is shown now. */
	private subject = 0;
	/** Completes when the last change has ended, however it did. */
	private lastEnd: Observable<never> = EMPTY;

	/**
	 * Sends a change once the one before it has ended: two that read a set and write it whole would otherwise undo each
	 * other. `source` answers once.
	 */
	run<T>(source: Observable<T>, done: (answer: T) => void): void {
		if (this.saving()) return;
		this.saving.set(true);
		this.forget();
		const { lastEnd, subject } = this;
		const end = new Subject<never>();
		this.lastEnd = end;
		const change = concat(lastEnd, source.pipe(take(1))).pipe(finalize(() => end.complete()));
		change.subscribe({
			next: (answer) => {
				if (subject === this.subject) this.saving.set(false);
				if (!this.isLeft) done(answer);
			},
			error: (error: unknown) => {
				if (subject !== this.subject) return;
				this.saving.set(false);
				this.refused.set(true);
				this.detail.set(errorMessageOf(error));
			}
		});
	}

	/** Takes the last refusal off the screen. */
	forget(): void {
		this.refused.set(false);
		this.detail.set(null);
	}

	/**
	 * The panel shows something else from now on. A change under way is still finished, and `run` still calls its
	 * `done`, but the next one is taken meanwhile, and its refusal is not put beside what it is not about.
	 */
	startOver(): void {
		this.subject++;
		this.saving.set(false);
		this.forget();
	}

	/** The page is gone: a change that ends after this must not lead the person anywhere. */
	leave(): void {
		this.isLeft = true;
	}
}

/** The changes of the component it is created in. */
export function catalogChange(): CatalogChange {
	const change = new CatalogChange();
	inject(DestroyRef).onDestroy(() => change.leave());
	return change;
}
