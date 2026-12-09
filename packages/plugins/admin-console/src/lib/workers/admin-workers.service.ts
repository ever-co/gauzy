import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import { IAdminWorkerHeartbeat } from '@gauzy/contracts';
import { isSchedulerQueueRootEnabled } from '@gauzy/scheduler';
import { AdminQueueReader } from './admin-queue-reader.service';
import { AdminWorkerHeartbeatService } from './admin-worker-heartbeat.service';
import {
	AdminQueueCountsState,
	AdminQueueMode,
	IAdminProcessPlugins,
	IAdminQueue,
	IAdminQueues,
	IAdminWorker
} from './admin-workers.types';
import { BacklogCardsService } from './backlog-cards.service';
import { isWorkerLost } from './worker-liveness';

function isQueueName(name: string | null | undefined): name is string {
	return Boolean(name);
}

/** The queues a process serves, by name, each once: those its jobs run on and those it reported. */
function queuesServedBy(report: IAdminWorkerHeartbeat): string[] {
	const ofJobs = (report.jobs ?? []).map((job) => job.queueName).filter(isQueueName);
	const reported = (report.queues ?? []).map((queue) => queue.name);
	return [...new Set([...ofJobs, ...reported])].sort();
}

function toWorker(report: IAdminWorkerHeartbeat, now: Date): IAdminWorker {
	return {
		nodeId: report.nodeId,
		processKind: report.processKind,
		release: report.release ?? null,
		startedAt: report.startedAt,
		lastSeenAt: report.lastSeenAt,
		lost: isWorkerLost(report.lastSeenAt, now),
		jobs: report.jobs ?? [],
		queues: queuesServedBy(report)
	};
}

function toProcessPlugins(report: IAdminWorkerHeartbeat): IAdminProcessPlugins {
	return {
		nodeId: report.nodeId,
		processKind: report.processKind,
		release: report.release ?? null,
		lastSeenAt: report.lastSeenAt,
		plugins: report.plugins ?? []
	};
}

/** The live processes that serve each queue, by queue name. */
function nodesByQueue(live: IAdminWorkerHeartbeat[]): Map<string, string[]> {
	const byQueue = new Map<string, string[]>();
	for (const report of live) {
		for (const name of queuesServedBy(report)) {
			const nodes = byQueue.get(name) ?? [];
			nodes.push(report.nodeId);
			byQueue.set(name, nodes);
		}
	}
	return byQueue;
}

/** A queue only other processes serve: the API holds no handle on it, so its counts are unknown, never zero. */
function notVisibleQueue(name: string, servedBy: Map<string, string[]>): IAdminQueue {
	return { name, servedBy: servedBy.get(name), state: AdminQueueCountsState.NOT_VISIBLE, counts: null };
}

function byName(left: IAdminQueue, right: IAdminQueue): number {
	return left.name.localeCompare(right.name);
}

/**
 * The workers, queues and plugins pages of the installation, from the processes' heartbeats, the queues this API
 * process registered and the outbox and webhook tables. Reads only; the routes that call this are the operator's.
 *
 * A process is lost once it has been silent for two minutes. The workers page lists every process with a report,
 * lost ones included with the jobs they reported last; the queues and plugins pages read the live ones only.
 */
@Injectable()
export class AdminWorkersService {
	constructor(
		private readonly heartbeats: AdminWorkerHeartbeatService,
		private readonly queues: AdminQueueReader,
		private readonly backlog: BacklogCardsService
	) {}

	/** Every process with a report, the most recent first, each marked lost or live at `now`. */
	async listWorkers(now = new Date()): Promise<IAdminWorker[]> {
		const reports = await this.heartbeats.listReports();
		return reports.map((report) => toWorker(report, now));
	}

	/** The plugins each live process loaded, as its last report states them. */
	async listPlugins(now = new Date()): Promise<IAdminProcessPlugins[]> {
		const live = await this.liveReports(now);
		return live.map(toProcessPlugins);
	}

	/**
	 * The mode, each queue's counts by name, and the backlog cards. In inline mode no queue store is read.
	 *
	 * A queue is listed when this API process registered it, or when a live process runs a job on it; one the API
	 * did not register answers `NOT_VISIBLE` with no counts.
	 */
	async readQueues(now = new Date()): Promise<IAdminQueues> {
		const backlog = await this.backlog.read();
		if (!isSchedulerQueueRootEnabled()) {
			return { mode: AdminQueueMode.INLINE, readAt: now, queues: [], backlog };
		}
		const servedBy = nodesByQueue(await this.liveReports(now));
		const queues = await this.queuesOf(servedBy, now);
		return { mode: AdminQueueMode.QUEUED, readAt: now, queues, backlog };
	}

	private async liveReports(now: Date): Promise<IAdminWorkerHeartbeat[]> {
		const reports = await this.heartbeats.listReports();
		return reports.filter((report) => !isWorkerLost(report.lastSeenAt, now));
	}

	private async queuesOf(servedBy: Map<string, string[]>, now: Date): Promise<IAdminQueue[]> {
		const registered = this.queues.registeredQueues();
		const counted = await Promise.all(registered.map((queue) => this.registeredQueueOf(queue, servedBy, now)));
		const registeredNames = new Set(registered.map((queue) => queue.name));
		const elsewhere = [...servedBy.keys()].filter((name) => !registeredNames.has(name));
		const notVisible = elsewhere.map((name) => notVisibleQueue(name, servedBy));
		return [...counted, ...notVisible].sort(byName);
	}

	private async registeredQueueOf(queue: Queue, servedBy: Map<string, string[]>, now: Date): Promise<IAdminQueue> {
		const reading = await this.queues.read(queue, now);
		return { name: queue.name, servedBy: servedBy.get(queue.name) ?? [], ...reading };
	}
}
