/**
 * The failure importer's pass in the worker: idle while no tenant uses the console, and run in a MikroORM request
 * context of its own under DB_ORM=mikro-orm once one does. The jobs whose run is over reach it from the refresher.
 */
jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore());
jest.mock('@gauzy/config', () => ({ getConfig: () => ({ plugins: [] }) }));

import { Logger } from '@nestjs/common';
import { EntityManager } from '@mikro-orm/core';
import {
	IMikroOrmOutsideRequest,
	mikroOrmOutsideRequest
} from '@gauzy/core/src/lib/core/testing/mikro-orm-outside-request';
import { AdminConsoleUsage } from './admin-console-usage';
import { AdminFailureImportPass } from './admin-failure-import-pass';
import { AdminFailureImporter } from './admin-failure-importer';
import { AdminJobSummaryRefresher } from './admin-job-summary-refresher';

/** The refresher, as far as it tells its listeners a run is over. */
class RunsOver {
	private readonly listeners: Array<(jobId: string) => void> = [];

	onRunOver(listener: (jobId: string) => void): void {
		this.listeners.push(listener);
	}

	tell(jobId: string): void {
		for (const listener of this.listeners) {
			listener(jobId);
		}
	}
}

/** The importer, recording the jobs noted and the passes it ran, with the entity manager each ran on. */
class RecordedImports {
	readonly noted: string[] = [];
	readonly passes: Array<EntityManager | null> = [];

	constructor(private readonly write: () => Promise<EntityManager | null> = async () => null) {}

	noteRunOver(jobId: string): void {
		this.noted.push(jobId);
	}

	async importFailures(): Promise<void> {
		this.passes.push(await this.write());
	}
}

function usageOf(on: boolean): AdminConsoleUsage {
	return { isOn: () => on } as unknown as AdminConsoleUsage;
}

describe('AdminFailureImportPass', () => {
	beforeEach(() => {
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
	});

	afterEach(() => jest.restoreAllMocks());

	it('notes each job whose run is over for the importer', () => {
		const runsOver = new RunsOver();
		const imports = new RecordedImports();
		const pass = new AdminFailureImportPass(
			runsOver as unknown as AdminJobSummaryRefresher,
			imports as unknown as AdminFailureImporter,
			usageOf(true)
		);

		pass.onModuleInit();
		runsOver.tell('invoice-reminders');

		expect(imports.noted).toEqual(['invoice-reminders']);
	});

	it('reads nothing while no tenant uses the console', async () => {
		const imports = new RecordedImports();
		const pass = new AdminFailureImportPass(
			new RunsOver() as unknown as AdminJobSummaryRefresher,
			imports as unknown as AdminFailureImporter,
			usageOf(false)
		);

		await pass.importWhileInUse();

		expect(imports.passes).toEqual([]);
	});

	describe('under DB_ORM=mikro-orm', () => {
		const originalOrm = process.env.DB_ORM;
		let mikroOrm: IMikroOrmOutsideRequest;

		beforeEach(async () => {
			mikroOrm = await mikroOrmOutsideRequest();
			process.env.DB_ORM = 'mikro-orm';
		});

		afterEach(async () => {
			if (originalOrm === undefined) {
				delete process.env.DB_ORM;
			} else {
				process.env.DB_ORM = originalOrm;
			}
			await mikroOrm.close();
		});

		it('imports in a MikroORM request context of its own once a tenant uses the console', async () => {
			const imports = new RecordedImports(() => mikroOrm.write());
			const pass = new AdminFailureImportPass(
				new RunsOver() as unknown as AdminJobSummaryRefresher,
				imports as unknown as AdminFailureImporter,
				usageOf(true),
				mikroOrm.orm
			);

			await pass.importWhileInUse();

			expect(imports.passes).toHaveLength(1);
			expect(imports.passes).not.toContain(mikroOrm.orm.em);
		});
	});
});
