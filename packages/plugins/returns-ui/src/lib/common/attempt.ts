import { computed, signal } from '@angular/core';
import { Observable } from 'rxjs';
import { errorCodeOf, isAnswered, isUncertain } from './returns-refusal';

interface IAttemptOptions<TBody, TAnswer> {
	submit: (body: TBody) => Observable<TAnswer>;
	/** The change is made. */
	done: (answer: TAnswer) => void;
	/** The change was refused, or the person went back without knowing whether it was made. */
	refused: (error: unknown) => void;
	/** Tells that the dialog closed. */
	closed: Observable<unknown>;
	/** Whether the API recognizes a request that it has seen before. */
	canRepeat?: boolean;
}

/**
 * What one dialog sends of a change that must not be made twice.
 *
 * What was entered is fixed from the moment it is sent, so the dialog always shows what was asked for. When no answer
 * came, nobody knows whether the change was made. It then stays fixed, and trying again sends the same request, which
 * the API recognizes; the same refund with another note would be a second refund. When that is refused as well, when
 * the API failed on the way, or where it cannot recognize a request, the dialog sends nothing more: the person goes
 * back and looks at the record first. After any other refusal it can be changed again.
 */
export class Attempt<TBody, TAnswer> {
	readonly saving = signal(false);
	readonly problem = signal<unknown>(null);
	/** The request that got no answer. */
	readonly unanswered = signal<TBody | null>(null);
	private readonly ended = signal(false);
	private isClosed = false;

	/** Nothing is sent now. */
	readonly inactive = computed(() => this.saving() || this.ended());
	/** What was entered cannot be changed: it is on its way, or nobody knows whether it was made. */
	readonly fixed = computed(() => this.inactive() || this.unanswered() !== null);
	/** What the person can do when nobody knows whether the change was made. */
	readonly hintKey = computed(() => {
		if (this.ended()) return 'RETURNS.DIALOG.ENDED';
		return this.unanswered() === null ? null : 'RETURNS.DIALOG.REPEATS';
	});

	constructor(private readonly options: IAttemptOptions<TBody, TAnswer>) {
		options.closed.subscribe(() => {
			this.isClosed = true;
			if (this.unanswered() !== null) options.refused(this.problem());
		});
	}

	send(body: TBody): void {
		this.saving.set(true);
		this.problem.set(null);
		this.options.submit(body).subscribe({
			next: (answer) => {
				this.unanswered.set(null);
				this.options.done(answer);
			},
			error: (error: unknown) => {
				this.saving.set(false);
				this.problem.set(error);
				this.fail(body, error);
			}
		});
	}

	private fail(body: TBody, error: unknown): void {
		const isOpen = !isAnswered(error) || errorCodeOf(error) === 'IDEMPOTENCY_IN_PROGRESS';
		if (isOpen && this.options.canRepeat !== false && !this.isClosed) {
			// The page behind stays as it is, so the request names the same version when it is sent again.
			this.unanswered.set(body);
			return;
		}
		this.ended.set(this.unanswered() !== null || isUncertain(error));
		this.unanswered.set(null);
		this.options.refused(error);
	}
}
