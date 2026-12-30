import { IPdfThread } from './pdf-threads.service';

/**
 * Waits for the answers of pdf.js, and no longer than the document may take. A thread that was ended, or that is
 * busy unpacking a page, does not answer at all.
 */
export class PdfAnswers {
	private readonly deadline: number;
	private readonly timer: NodeJS.Timeout;
	private isOver = false;
	private error?: Error;
	private giveUp: () => void = () => undefined;

	/**
	 * @param timeLimitMs How long all of the answers may take together.
	 * @param thread The thread they come from, if any.
	 */
	constructor(timeLimitMs: number, thread: IPdfThread | null) {
		this.deadline = Date.now() + timeLimitMs;
		this.timer = setTimeout(() => {
			this.isOver = true;
			this.giveUp();
		}, timeLimitMs);
		thread?.onEnd((error) => {
			this.error = error;
			this.giveUp();
		});
	}

	get isTimeUp(): boolean {
		return this.isOver || Date.now() > this.deadline;
	}

	/**
	 * Waits for one answer. Only one is waited for at a time.
	 *
	 * @returns The answer, or `undefined` when the time was up first.
	 */
	next<T>(answer: Promise<T>): Promise<T | undefined> {
		return new Promise((resolve, reject) => {
			this.giveUp = () => {
				if (this.error) {
					reject(this.error);
					return;
				}
				resolve(undefined);
			};
			answer.then(resolve, reject);
			if (this.isOver || this.error) {
				this.giveUp();
			}
		});
	}

	/** Stops the clock. */
	stop(): void {
		clearTimeout(this.timer);
	}
}
