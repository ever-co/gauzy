import { Injectable, OnApplicationBootstrap, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { MikroORM } from '@mikro-orm/core';
import { runInMikroOrmContext } from '@gauzy/core';
import { ADMIN_CONSOLE_POLL_MS } from './admin-console-schedule.bootstrap';
import { AdminConsoleUsage } from './admin-console-usage';
import { AdminFailureImporter } from './admin-failure-importer';
import { AdminJobSummaryRefresher } from './admin-job-summary-refresher';
import { RepeatingPass } from './repeating-pass';

/**
 * Runs the failure importer in the worker's half: the jobs whose run is over are noted as the summary refresher
 * rebuilds them, and every ten seconds their failed attempts and the new dead letters are handed to the error log.
 *
 * Nothing of it runs while no tenant uses the console: the pass reads and writes nothing then. Each pass runs in a
 * MikroORM request context of its own under DB_ORM=mikro-orm. At shutdown the pass stops without waiting for one in
 * progress, which only reads: what it would hand in is lost with the process's buffer anyway.
 */
@Injectable()
export class AdminFailureImportPass implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
	private readonly pass: RepeatingPass;

	constructor(
		private readonly refresher: AdminJobSummaryRefresher,
		private readonly importer: AdminFailureImporter,
		private readonly usage: AdminConsoleUsage,
		/** Opens the MikroORM request context each pass runs in under DB_ORM=mikro-orm. */
		@Optional() private readonly orm?: MikroORM
	) {
		this.pass = new RepeatingPass('failure import', ADMIN_CONSOLE_POLL_MS, () => this.importWhileInUse());
	}

	onModuleInit(): void {
		this.refresher.onRunOver((jobId) => this.importer.noteRunOver(jobId));
	}

	onApplicationBootstrap(): void {
		this.pass.start();
	}

	onModuleDestroy(): void {
		void this.pass.stop();
	}

	/** One pass: the failures handed in while a tenant uses the console; nothing read otherwise. */
	async importWhileInUse(): Promise<void> {
		if (!this.usage.isOn()) {
			return;
		}
		await runInMikroOrmContext(this.orm, () => this.importer.importFailures());
	}
}
