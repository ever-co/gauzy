import { Injectable, OnApplicationBootstrap, OnModuleDestroy, Optional } from '@nestjs/common';
import { MikroORM } from '@mikro-orm/core';
import { runInMikroOrmContext } from '@gauzy/core';
import { AdminConsoleUsage } from '../schedule/admin-console-usage';
import { RepeatingPass } from '../schedule/repeating-pass';
import { AdminErrorLogWriter } from './admin-error-log.writer';
import { ErrorOccurrenceSink } from './error-occurrence.sink';

/** How often the buffer is written. */
export const ERROR_FLUSH_MS = 5_000;

/** How often the flush reads whether a tenant uses the console. */
export const ERROR_USAGE_CHECK_MS = 60_000;

/**
 * Writes the sink's buffer to the error log, in every process that binds the sink and whose deployment switched
 * capture on (`GAUZY_ADMIN_ERROR_CAPTURE_ENABLED=true`); elsewhere it never runs.
 *
 * Nothing is written while no tenant uses the console: whether one does is read at boot and once a minute, and the
 * sink takes no server error until one does. Occurrences that wait while the last read said none does (failed runs the
 * worker's half handed in on its own read) have it read again at once; when none does, they are dropped unwritten.
 * While that read fails they wait in the bounded buffer: only a read that answers off drops them.
 *
 * Every five seconds the buffer is taken out and written, in a MikroORM request context of its own under
 * DB_ORM=mikro-orm. A write that fails is logged by the pass and its occurrences are not tried again; the next ones
 * are written on the next pass. At shutdown the pass stops: what came in the last seconds is not written.
 */
@Injectable()
export class AdminErrorFlush implements OnApplicationBootstrap, OnModuleDestroy {
	private readonly pass: RepeatingPass;
	private usageReadAt: number | null = null;

	constructor(
		private readonly sink: ErrorOccurrenceSink,
		private readonly usage: AdminConsoleUsage,
		private readonly writer: AdminErrorLogWriter,
		/** Opens the MikroORM request context each write runs in under DB_ORM=mikro-orm. */
		@Optional() private readonly orm?: MikroORM
	) {
		this.pass = new RepeatingPass('error log flush', ERROR_FLUSH_MS, () => this.flush());
	}

	/**
	 * Reads whether a tenant uses the console now, then writes every five seconds; never starts where the deployment
	 * did not switch capture on, so that process reads and writes nothing for the error log.
	 */
	onApplicationBootstrap(): void {
		if (!this.sink.isCapturing()) {
			return;
		}
		this.pass.start();
		void this.pass.runOnce();
	}

	async onModuleDestroy(): Promise<void> {
		await this.pass.stop();
	}

	/** One pass: whether a tenant uses the console when it is due, then the buffer written, or dropped while none does. */
	async flush(): Promise<void> {
		if (!this.sink.isCapturing()) {
			return;
		}
		const inUse = await this.readUsageWhenDue();
		this.sink.takeHttpErrors(inUse);
		if (this.sink.size() === 0) {
			return;
		}
		const offUnconfirmed = !inUse && this.usage.lastReadFailed();
		if (offUnconfirmed) {
			return;
		}
		const drafts = this.sink.drain();
		if (!inUse) {
			return;
		}
		await runInMikroOrmContext(this.orm, () => this.writer.write(drafts));
	}

	private async readUsageWhenDue(): Promise<boolean> {
		const waitingWhileOff = this.sink.size() > 0 && !this.usage.isOn();
		const due = this.usageReadIsDue();
		if (!due && !waitingWhileOff) {
			return this.usage.isOn();
		}
		this.usageReadAt = Date.now();
		return this.usage.refresh();
	}

	private usageReadIsDue(): boolean {
		if (this.usageReadAt === null) {
			return true;
		}
		return Date.now() - this.usageReadAt >= ERROR_USAGE_CHECK_MS;
	}
}
