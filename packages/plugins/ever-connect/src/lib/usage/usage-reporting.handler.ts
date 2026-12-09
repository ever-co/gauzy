import { Inject, Injectable, Logger, OnModuleInit, Optional, Type } from '@nestjs/common';
import { AuditEntry, EverConnectAuditService } from '../ever-connect-audit.service';
import { EVER_CONNECT_CLOCK } from '../ever-connect.constants';
import { EverConnectEntitlementService } from '../ever-connect-entitlement.service';
import { EverConnectIntegrationStateService } from '../ever-connect-integration-state.service';
import { EverConnectPlatformService, errorCode, isCredentialRevoked } from '../ever-connect-platform.service';
import { EverConnectSignals } from '../ever-connect-signals';
import { EverConnectStore, IntegrationRecord, LinkRecord } from '../ever-connect.store';
import { requiredFeature } from '../integrations/integration-definitions';
import { IntegrationHandler, IntegrationHandlerRegistry } from '../integrations/integration-handler.registry';
import { ProblemError, RateLimitedError } from '../sdk';
import { EMPLOYEES_METER, isUsageReportingEnabled, USAGE_REPORTING } from './usage-reporting.config';

type Env = Record<string, string | undefined>;

/**
 * How far this installation's clock may be ahead of Ever Platform's: the day a report names is the day (UTC) of five
 * minutes ago, so a report sent just after midnight never names a day that has not started on Ever Platform (which
 * refuses a period not started).
 */
const CLOCK_SKEW_MS = 300_000;

/**
 * What one report of a link came to: sent, nothing to send (or not sent now), or the pass stops (Ever Platform answered
 * `429`, or revoked the installation's credentials).
 */
type ReportOutcome = 'sent' | 'skipped' | 'stop';

/** An audit entry whose write failed, with the link of its report. */
type QueuedAudit = { linkId: string; entry: AuditEntry };

/** The day (`YYYY-MM-DD`, UTC) a report sent at `now` names. */
export function reportDay(now: number): string {
	return new Date(now - CLOCK_SKEW_MS).toISOString().slice(0, 10);
}

/**
 * The usage report: the handler of `usage_reporting`, registered only with `EVER_CONNECT_USAGE_REPORTING_ENABLED=true`
 * (see `usageReportingProviders`). Without it the integration reads "coming soon" and nothing of it moves.
 *
 * Nothing is counted or sent for an organization before its link has the integration enabled on Ever Platform (a
 * consent in app.ever.co; on Ever Cloud, the cloud terms) and its entitlement grants `features.usage_reporting`.
 * Then, once a day (at the heartbeat, by the process holding the connection's lease) and once when it is enabled:
 *
 * - the active employees of the linked Gauzy organization are counted here (`EverConnectStore.activeEmployees`);
 * - the count is sent as the meter `employees.reported` for that day (`POST /v1/instances/me/usage`, with the link in
 *   `Ever-Link-Id`): a count only, never a name, an address or an id of a person. The idempotency key names the link,
 *   the day and the count, so a report sent again is taken once, and a later count of the same day replaces it;
 * - a report Ever Platform refuses (`422`) is not sent again that day; one it could not take now (no answer, a server
 *   error, the integration not enabled there yet) is sent again at the next heartbeat.
 *
 * The day of the last report each link sent is kept in memory only: a count is no secret and the report is a gauge,
 * so the one a restarted process sends again for the same day and count is taken once (its idempotency key), and a
 * changed count replaces the day's.
 *
 * Switched off (here, by the operator's policy, by `EVER_CONNECT_INTEGRATIONS_DENY` or in app.ever.co), unlinked or
 * disconnected: reports stop. Nothing sent before is withdrawn (Ever Platform keeps the daily counts as its consent
 * screen says).
 */
@Injectable()
export class UsageReportingHandler implements IntegrationHandler, OnModuleInit {
	readonly key = USAGE_REPORTING;
	private readonly logger = new Logger('EverConnect');
	private readonly now: () => number;
	/** The report in flight for each link (by its id): one at a time. */
	private readonly inFlight = new Map<string, Promise<ReportOutcome>>();
	/** The day (`YYYY-MM-DD`, UTC) of the last report Ever Platform took, or refused for good, for each link. */
	private readonly reported = new Map<string, string>();
	/** How many times the integration went off for each link in this process: a report started before stays unsent. */
	private readonly offs = new Map<string, number>();
	/** The links a pass stopped by a `429` left out: the next pass tries them first. */
	private readonly deferred = new Set<string>();
	/**
	 * The audit entries of reports already taken (or refused) whose write failed, with their link: saved again at the
	 * next heartbeat, without sending the report again. Kept in memory only, like the day of the last report.
	 */
	private readonly unaudited = new Map<number, QueuedAudit>();
	/** The queue key of the next audit entry: each report's entry has its own, even two of one day with one count. */
	private nextAuditKey = 0;

	constructor(
		private readonly platform: EverConnectPlatformService,
		private readonly store: EverConnectStore,
		private readonly states: EverConnectIntegrationStateService,
		private readonly entitlements: EverConnectEntitlementService,
		private readonly audit: EverConnectAuditService,
		private readonly signals: EverConnectSignals,
		private readonly handlers: IntegrationHandlerRegistry,
		@Optional() @Inject(EVER_CONNECT_CLOCK) clock?: { now: () => number }
	) {
		this.now = clock?.now ?? (() => Date.now());
	}

	onModuleInit(): void {
		this.handlers.register(this);
	}

	/** Enabled for a link: today's count is sent at once. */
	async onEnable(row: IntegrationRecord): Promise<void> {
		await this.report(row);
	}

	/**
	 * Off: reports stop. A report of the link already on its way here (counting, or waiting for the client) is not sent:
	 * the row is read again, and this process's off is checked, right before the request. The day of the last one is
	 * forgotten.
	 */
	async onDisable(row: IntegrationRecord): Promise<void> {
		this.offs.set(row.scope, (this.offs.get(row.scope) ?? 0) + 1);
		this.reported.delete(row.scope);
		this.deferred.delete(row.scope);
	}

	/** The day (`YYYY-MM-DD`, UTC) of the last report of a link this process sent, or `null`. */
	lastReported(linkId: string): string | null {
		return this.reported.get(linkId) ?? null;
	}

	/**
	 * At each heartbeat: each link with the integration enabled whose report of today was not taken yet, the links
	 * reported longest ago first. When Ever Platform answers `429` (or revokes the installation) the pass stops there:
	 * the links it did not try are tried first at the next heartbeat (before the one that answered `429`).
	 */
	async retry(): Promise<void> {
		await this.saveUnaudited();
		const rows = (await this.store.integrations({ name: USAGE_REPORTING })).filter((row) => row.enabled);
		const left = (row: IntegrationRecord) => (this.deferred.has(row.scope) ? 0 : 1);
		const last = (row: IntegrationRecord) => this.reported.get(row.scope) ?? '';
		rows.sort((a, b) => left(a) - left(b) || last(a).localeCompare(last(b)));
		for (const [i, row] of rows.entries()) {
			this.deferred.delete(row.scope);
			if ((await this.report(row)) === 'stop') {
				for (const untried of rows.slice(i + 1)) this.deferred.add(untried.scope);
				return;
			}
		}
	}

	/** Sends today's count of the row's link, unless one was taken today already. One report per link at a time. */
	private report(row: IntegrationRecord): Promise<ReportOutcome> {
		const running = this.inFlight.get(row.scope);
		if (running) return running;
		const work = this.send(row).finally(() => this.inFlight.delete(row.scope));
		this.inFlight.set(row.scope, work);
		return work;
	}

	private async send(given: IntegrationRecord): Promise<ReportOutcome> {
		const offs = this.offs.get(given.scope) ?? 0;
		const row = (await this.store.integration(given.scope, given.name)) ?? given;
		const link = await this.gate(row);
		if (!link) {
			return 'skipped';
		}
		const day = reportDay(this.now());
		if (this.reported.get(link.linkId) === day) {
			// Taken (or refused for good) today already.
			return 'skipped';
		}
		const quantity = await this.store.activeEmployees(link.tenantId, link.organizationId);
		try {
			const client = await this.platform.getClient();
			// Switched off meanwhile (here, by the policy, in another process, or by Ever Platform): not sent. Nothing is
			// awaited between the last check (this process's off) and the request.
			if (!(await this.stillOn(row)) || !this.unchanged(given.scope, offs)) {
				return 'skipped';
			}
			await client.instances.usage(
				link.linkId,
				{ items: [{ meter_key: EMPLOYEES_METER, quantity, period: day }] },
				`usage:${link.linkId}:${day}:${quantity}`
			);
		} catch (error) {
			if (isCredentialRevoked(error)) {
				this.signals.revoked$.next();
				return 'stop';
			}
			if (error instanceof ProblemError && error.status === 422) {
				// Refused for good (a meter this link may not report, a period Ever Platform does not take): not sent
				// again today, unless it was switched off meanwhile (a switch-on today tries again).
				if (this.unchanged(given.scope, offs)) this.reported.set(link.linkId, day);
				await this.record(link, day, quantity, 'refused');
				this.logger.warn(`A usage report was refused by Ever Platform (${errorCode(error)}).`);
				return 'skipped';
			}
			// Not taken now (no answer, a server error, too many requests, the integration not enabled there yet): at
			// the next heartbeat.
			this.logger.warn(
				`A usage report could not be sent now (${errorCode(error)}); it is sent again at the next heartbeat.`
			);
			const limited =
				error instanceof RateLimitedError || (error instanceof ProblemError && error.status === 429);
			return limited ? 'stop' : 'skipped';
		}
		// Switched off while the request was on its way: the day is not kept, so a switch-on today reports again.
		if (this.unchanged(given.scope, offs)) this.reported.set(link.linkId, day);
		await this.record(link, day, quantity, 'accepted');
		return 'sent';
	}

	/** Whether the integration of the link did not go off in this process since `offs` was read. */
	private unchanged(scope: string, offs: number): boolean {
		return (this.offs.get(scope) ?? 0) === offs;
	}

	/**
	 * Whether the integration is still on for the row's link, read again from the database: enabled, not denied here,
	 * connected and the link live (the feature was checked by the gate). The last check before a request.
	 */
	private async stillOn(row: IntegrationRecord): Promise<boolean> {
		const [current, connection, denied, link] = await Promise.all([
			this.store.integration(row.scope, row.name),
			this.store.connection(),
			this.states.deniedBy(USAGE_REPORTING),
			this.store.linkById(row.scope)
		]);
		return (
			!!current?.enabled &&
			current.state === 'enabled' &&
			connection.status === 'connected' &&
			!denied &&
			link?.status === 'linked'
		);
	}

	/**
	 * Whether this row's link may report now: connected, not denied here, the link live, the integration enabled and
	 * `features.usage_reporting` granted. Makes no request.
	 */
	private async gate(row: IntegrationRecord): Promise<LinkRecord | null> {
		if (!row.enabled || row.state !== 'enabled') return null;
		const connection = await this.store.connection();
		if (connection.status !== 'connected' || (await this.states.deniedBy(USAGE_REPORTING))) return null;
		const link = await this.store.linkById(row.scope);
		if (!link || link.status !== 'linked') return null;
		const feature = requiredFeature(USAGE_REPORTING);
		if (feature) {
			const { features } = await this.entitlements.features(link.tenantId, link.organizationId);
			if (features[feature] !== true) return null;
		}
		return link;
	}

	/**
	 * Saves the audit entry of a report Ever Platform took or refused. The report is already settled at this point, so a
	 * failed write never sends it again and never stops the pass: the entry is kept and saved again at the next heartbeat,
	 * with the time of the report.
	 */
	private async record(
		link: LinkRecord,
		day: string,
		quantity: number,
		result: 'accepted' | 'refused'
	): Promise<void> {
		const entry: AuditEntry = {
			at: this.now(),
			action: 'usage.report',
			actorLabel: 'system',
			tenantId: link.tenantId,
			organizationId: link.organizationId,
			integration: USAGE_REPORTING,
			details: { link_id: link.linkId, period: day, count: quantity, result }
		};
		await this.write(++this.nextAuditKey, { linkId: link.linkId, entry });
	}

	/**
	 * Saves the audit entries whose write failed. Each entry is taken from the queue before its write, so overlapping
	 * passes never save one twice. An entry whose link is gone (its organization was deleted and its history purged) is
	 * dropped, so the purged history does not come back.
	 */
	private async saveUnaudited(): Promise<void> {
		for (const key of [...this.unaudited.keys()]) {
			const queued = this.unaudited.get(key);
			if (!queued) {
				continue; // Taken by an overlapping pass.
			}
			this.unaudited.delete(key);
			let link: LinkRecord | null;
			try {
				link = await this.store.linkById(queued.linkId);
			} catch {
				this.unaudited.set(key, queued);
				continue;
			}
			if (link) {
				await this.write(key, queued);
			}
		}
	}

	/** Saves one audit entry; when the write fails, the entry is queued for the next heartbeat. */
	private async write(key: number, queued: QueuedAudit): Promise<void> {
		try {
			await this.audit.record(queued.entry);
		} catch (error) {
			this.unaudited.set(key, queued);
			this.logger.warn(
				`The audit entry of a usage report could not be saved now (${errorCode(error)}); it is saved again at the next heartbeat.`
			);
		}
	}
}

/**
 * The usage report's handler, only with `EVER_CONNECT_USAGE_REPORTING_ENABLED=true` (and the connection loaded):
 * otherwise it is not registered at all, the integration reads "coming soon", and nothing is counted or sent.
 */
export function usageReportingProviders(
	env: Env = process.env,
	warn: (message: string) => void = () => undefined
): Array<Type<unknown>> {
	return isUsageReportingEnabled(env, warn) ? [UsageReportingHandler] : [];
}
