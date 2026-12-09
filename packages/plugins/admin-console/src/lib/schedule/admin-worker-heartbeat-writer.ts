import { Inject, Injectable } from '@nestjs/common';
import { getConfig } from '@gauzy/config';
import { AdminProcessKind, IAdminHeartbeatPlugin } from '@gauzy/contracts';
import { SchedulerService } from '@gauzy/scheduler';
import { pluginClassName } from '../common/plugin-class-name';
import { AdminWorkerHeartbeatService } from '../workers/admin-worker-heartbeat.service';
import { ADMIN_CONSOLE_NODE_ID } from './admin-console-node';
import { toHeartbeatJob } from './scheduled-jobs';

/** The longest release the heartbeat's `release` column holds. */
const RELEASE_LENGTH = 40;

/** The release this process runs, as the deployment states it, or none. */
function releaseOf(env: NodeJS.ProcessEnv): string | null {
	const release = env['GAUZY_APP_VERSION']?.trim();
	if (!release) {
		return null;
	}
	return release.slice(0, RELEASE_LENGTH);
}

/** The plugins this process loaded, by class name. */
function loadedPlugins(): IAdminHeartbeatPlugin[] {
	const plugins = getConfig().plugins ?? [];
	return plugins.map((plugin) => ({ name: pluginClassName(plugin), enabled: true }));
}

/** When this process started. */
function processStartedAt(): Date {
	return new Date(Date.now() - Math.round(process.uptime() * 1000));
}

/**
 * This worker's heartbeat, every 30 seconds: the jobs it registered with whether each is enabled and running now,
 * the plugins it loaded, its release and when it started. Queue counts are not reported yet.
 *
 * A report that cannot be written is logged by its pass and sent again on the next one; it never touches a job.
 */
@Injectable()
export class AdminWorkerHeartbeatWriter {
	private readonly startedAt = processStartedAt();

	constructor(
		private readonly scheduler: SchedulerService,
		private readonly heartbeats: AdminWorkerHeartbeatService,
		@Inject(ADMIN_CONSOLE_NODE_ID) private readonly nodeId: string
	) {}

	/** Writes one report of this process. */
	async beat(): Promise<void> {
		await this.heartbeats.report({
			nodeId: this.nodeId,
			processKind: AdminProcessKind.WORKER,
			release: releaseOf(process.env),
			startedAt: this.startedAt,
			lastSeenAt: new Date(),
			jobs: this.scheduler.listJobs().map(toHeartbeatJob),
			queues: null,
			plugins: loadedPlugins()
		});
	}
}
