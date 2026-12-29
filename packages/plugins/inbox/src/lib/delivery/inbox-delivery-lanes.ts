import { Logger } from '@nestjs/common';
import { ID } from '@gauzy/contracts';
import {
	INBOX_DELIVERY_LANE_BUDGET_MS,
	INBOX_DELIVERY_LANES,
	INBOX_DELIVERY_PUT_OFF_RENEWAL_MS,
	INBOX_DELIVERY_SEND_WAIT_MS
} from './inbox-delivery.constants';

/** Whether the work ends (well or not) within the time. */
async function endsWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<boolean>((resolve) => {
		timer = setTimeout(() => resolve(false), ms);
	});
	try {
		return await Promise.race([work.then(() => true), timeout]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Sends the deliveries of one channel: each tenant's one after another, a few tenants at a time. A tenant can have a
 * mail server of its own, and one that stalls must hold up that tenant's deliveries only.
 */
export class InboxDeliveryLanes {
	private readonly logger = new Logger(InboxDeliveryLanes.name);
	/** Tenants with a delivery a sweep stopped waiting for: nothing more is started for them until it ends. */
	private readonly busy = new Set<ID>();
	/** Tenants whose deliveries the last sweep did not finish. */
	private readonly unfinished = new Set<ID>();

	/** The tenants left out of everyone's batch, so that a long list of one never fills it. */
	setApart(): ID[] {
		return [...new Set([...this.busy, ...this.unfinished])];
	}

	/** The tenants to go on with, in a batch of their own. */
	toContinue(): ID[] {
		return [...this.unfinished].filter((tenantId) => !this.busy.has(tenantId));
	}

	/**
	 * Runs the jobs. A job that takes too long goes on by itself, and `putOff` keeps every other sweep away from it.
	 *
	 * @throws What a job threw, once the other tenants' jobs are done.
	 */
	async run<T>(
		jobs: T[],
		tenantOf: (job: T) => ID,
		send: (job: T) => Promise<void>,
		putOff: (job: T, from?: Date) => Promise<void>
	): Promise<void> {
		const lanes = new Map<ID, T[]>();
		for (const job of jobs) {
			const tenantId = tenantOf(job);
			const lane = lanes.get(tenantId);
			if (lane) lane.push(job);
			else lanes.set(tenantId, [job]);
		}
		const waiting = [...lanes];
		const runner = async () => {
			for (let next = waiting.shift(); next; next = waiting.shift()) {
				const [tenantId, lane] = next;
				await this.runLane(tenantId, lane, send, putOff);
			}
		};
		const outcomes = await Promise.allSettled(Array.from({ length: INBOX_DELIVERY_LANES }, runner));
		const failure = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
		if (failure) throw failure.reason;
	}

	private async runLane<T>(
		tenantId: ID,
		lane: T[],
		send: (job: T) => Promise<void>,
		putOff: (job: T, from?: Date) => Promise<void>
	): Promise<void> {
		const startedAt = Date.now();
		this.unfinished.delete(tenantId);
		for (const job of lane) {
			if (Date.now() - startedAt >= INBOX_DELIVERY_LANE_BUDGET_MS) {
				this.unfinished.add(tenantId);
				return;
			}
			const sending = send(job);
			if (!(await endsWithin(sending, INBOX_DELIVERY_SEND_WAIT_MS))) {
				this.leave(tenantId, sending, () => putOff(job, new Date()));
				await putOff(job);
				return;
			}
		}
	}

	private leave(tenantId: ID, sending: Promise<void>, putOffAgain: () => Promise<void>): void {
		this.logger.warn(`Inbox delivery: a delivery of tenant ${tenantId} takes long; the sweep goes on without it`);
		this.unfinished.add(tenantId);
		this.busy.add(tenantId);
		const renewal = setInterval(() => {
			putOffAgain().catch((error) =>
				this.logger.warn(`Inbox delivery: a late delivery of tenant ${tenantId} was not put off: ${error?.message}`)
			);
		}, INBOX_DELIVERY_PUT_OFF_RENEWAL_MS);
		renewal.unref();
		sending
			.catch((error) => this.logger.warn(`Inbox delivery: a late delivery of tenant ${tenantId} failed: ${error?.message}`))
			.finally(() => {
				clearInterval(renewal);
				this.busy.delete(tenantId);
			});
	}
}
