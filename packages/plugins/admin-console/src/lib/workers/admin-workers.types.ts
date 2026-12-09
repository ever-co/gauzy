import { IAdminHeartbeatJob, IAdminHeartbeatPlugin, IAdminWorkerHeartbeat, ID } from '@gauzy/contracts';

/** A process as the workers page reads it: its latest report, and whether it has fallen silent. */
export interface IAdminWorker extends Pick<
	IAdminWorkerHeartbeat,
	'nodeId' | 'processKind' | 'release' | 'startedAt' | 'lastSeenAt'
> {
	/** Silent for two minutes or more. Its jobs are then the ones it reported last, before it fell silent. */
	lost: boolean;
	/** The jobs it registered, each with whether it is enabled and was running at its last report. */
	jobs: IAdminHeartbeatJob[];
	/** The queues it serves, by name: those its jobs run on and those it reported. */
	queues: string[];
}

/** The plugins a live process loaded, as its last report states them. */
export interface IAdminProcessPlugins extends Pick<
	IAdminWorkerHeartbeat,
	'nodeId' | 'processKind' | 'release' | 'lastSeenAt'
> {
	plugins: IAdminHeartbeatPlugin[];
}

/** How the deployment runs its background work. */
export enum AdminQueueMode {
	/** On queues: a queue store is configured and the processes enqueue to it. */
	QUEUED = 'QUEUED',
	/** Inline: no queue store, each process runs its background work itself. */
	INLINE = 'INLINE'
}

/** What the API could read of a queue. */
export enum AdminQueueCountsState {
	/** Counted by this API process. */
	COUNTED = 'COUNTED',
	/** Served by another process only: this API process has no handle on it, so its counts are unknown. */
	NOT_VISIBLE = 'NOT_VISIBLE',
	/** Registered here, and the queue store did not answer in time or answered an error. */
	UNREACHABLE = 'UNREACHABLE'
}

/** One queue's counts, as the queue store answers them. */
export interface IAdminQueueCounts {
	waiting: number;
	active: number;
	delayed: number;
	completed: number;
	failed: number;
	/** How long the oldest waiting job has waited; none when nothing waits. */
	oldestWaitingMs: number | null;
	/** Jobs completed in the last minute; unknown while no consumer of the queue collects metrics. */
	perMinute: number | null;
}

/** What this process could read of one queue. */
export interface IAdminQueueReading {
	state: AdminQueueCountsState;
	/** Only when counted. */
	counts: IAdminQueueCounts | null;
}

/** A queue as the queues page reads it. */
export interface IAdminQueue extends IAdminQueueReading {
	name: string;
	/** The live processes that run a job on it, by node. */
	servedBy: string[];
}

/** Rows still to be handed on: waiting for their first attempt, or failing with another attempt scheduled. */
export interface IAdminBacklogCount {
	pending: number;
	failing: number;
	/** When the oldest of them was written; none when nothing waits. */
	oldestAt: Date | null;
}

/** One consumer's undelivered events: its lag is how long ago the oldest was written. */
export interface IAdminConsumerBacklog extends IAdminBacklogCount {
	consumerKey: string;
}

/** One webhook endpoint's deliveries still to be made, of an endpoint with failing deliveries. */
export interface IAdminEndpointBacklog extends IAdminBacklogCount {
	subscriptionId: ID;
	tenantId: ID | null;
}

/** The event outbox: events not yet dispatched, and per consumer the deliveries not yet acknowledged. */
export interface IAdminOutboxBacklog extends IAdminBacklogCount {
	consumers: IAdminConsumerBacklog[];
}

/** The webhook deliveries still to be made, and the endpoints whose deliveries fail. */
export interface IAdminWebhookBacklog extends IAdminBacklogCount {
	endpoints: IAdminEndpointBacklog[];
}

/** The backlog cards of the queues page: counts only, of every tenant. */
export interface IAdminBacklogCards {
	outbox: IAdminOutboxBacklog;
	webhooks: IAdminWebhookBacklog;
}

/** The queues page: the mode, each queue's counts, and the outbox and webhook backlog. */
export interface IAdminQueues {
	mode: AdminQueueMode;
	/** The instant the counts were read: a lag is this minus an `oldestAt`. */
	readAt: Date;
	/** Empty in inline mode. */
	queues: IAdminQueue[];
	backlog: IAdminBacklogCards;
}
