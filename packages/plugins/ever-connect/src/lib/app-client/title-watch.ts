import { createHash, createHmac } from 'node:crypto';
import {
	retractTitle,
	StaleApproval,
	titlePreview,
	type ConsultationGrant,
	type ReadTitle,
	type RegisterTitle,
	type TitleSource
} from './consultation';

const TABLE = 'ever_connect_title_watch';
const LEASE_MS = 15000;
const INTERVAL_MS = 5000;

type Row = Record<string, unknown>;

/** Only the existing dialect-aware store can execute queries. */
interface Store {
	q(name: string): string;
	ph(position: number): string;
	run(sql: string, values: unknown[]): Promise<{ rows: Row[] }>;
	insertIgnore(table: string, row: Row): Promise<boolean>;
	update(table: string, row: Row, where: Row): Promise<number>;
}

interface Watch {
	tenantId: string;
	organizationId: string;
	memberId: string;
	source: TitleSource;
	revision: number;
	observedAt: number;
	expiresAt: number;
	proof: string;
}

interface Options {
	store: Store;
	grant(watch: Watch): Promise<ConsultationGrant>;
	member(watch: Watch): Promise<boolean>;
	title(source: TitleSource): ReadTitle;
	send?: typeof fetch;
	onFailure(): void;
}

function proof(approval: string) {
	return createHash('sha256').update(approval).digest('hex');
}

// Reconstruct the destination only from the current verified binding. A queued row cannot
// authorize a different recipient, record, audience, installation, link or credential.
function binding(grant: ConsultationGrant, w: Watch) {
	const feed = grant[w.source];
	if (!feed) throw new Error('company_title_unavailable');
	return createHmac('sha256', feed.credential)
		.update(
			JSON.stringify([
				'title-withdrawal-v1',
				grant.tenantId,
				grant.organizationId,
				grant.memberId,
				grant.instanceId,
				grant.linkId,
				grant.everOrgId,
				grant.apiOrigin,
				grant.platformOrigin,
				grant.consentRef,
				grant.expiresAt,
				grant.sources,
				w.source,
				feed,
				w.revision,
				w.observedAt,
				w.expiresAt,
				w.proof
			])
		)
		.digest('hex');
}

function parse(row: Row): Watch {
	const watch = {
		tenantId: String(row.tenantId),
		organizationId: String(row.organizationId),
		memberId: String(row.memberId),
		source: row.source as TitleSource,
		revision: Number(row.revision),
		observedAt: Number(row.observedAt),
		expiresAt: Number(row.expiresAt),
		proof: String(row.proof)
	};
	if (
		!['evidence', 'documents'].includes(watch.source) ||
		![watch.revision, watch.observedAt, watch.expiresAt].every(Number.isSafeInteger) ||
		!['watch', 'retract'].includes(String(row.state))
	)
		throw new Error('company_title_unavailable');
	return watch;
}

/** One durable obligation per reviewed publication, including uncertain HTTP outcomes.
 * Workers can only withdraw. Restoring access never authorizes another publication. */
export class TitleWatch {
	private readonly shutdown = new AbortController();
	private timer?: ReturnType<typeof setInterval>;
	private busy = false;

	private readonly options: Options;

	constructor(options: Options) {
		this.options = options;
	}

	readonly register: RegisterTitle = async (grant, source, approval, observedAt, expiresAt) => {
		const { tenantId, organizationId, memberId } = grant;
		const watch = {
			tenantId,
			organizationId,
			memberId,
			source,
			revision: Number(approval.split('.')[0]),
			observedAt,
			expiresAt,
			proof: proof(approval)
		};
		const id = binding(grant, watch);
		const { store } = this.options;
		this.shutdown.signal.throwIfAborted();
		const added = await store.insertIgnore(TABLE, {
			id,
			...watch,
			dueAt: Date.now() + INTERVAL_MS,
			state: 'watch'
		});
		if (!added) {
			const { rows } = await store.run(
				'SELECT * FROM ' + store.q(TABLE) + ' WHERE ' + store.q('id') + ' = ' + store.ph(1),
				[id]
			);
			if (rows.length !== 1 || rows[0].state !== 'watch' || binding(grant, parse(rows[0])) !== id) {
				throw new StaleApproval();
			}
		}
	};

	start() {
		if (this.timer || this.shutdown.signal.aborted) return;
		this.timer = setInterval(() => void this.tick(), INTERVAL_MS);
		this.timer.unref();
		void this.tick();
	}

	stop() {
		clearInterval(this.timer);
		this.shutdown.abort();
	}

	async tick() {
		if (this.busy || this.shutdown.signal.aborted) return;
		this.busy = true;
		try {
			const { store } = this.options;
			const table = store.q(TABLE);
			const due = store.q('dueAt');
			const expires = store.q('expiresAt');
			const at = Date.now();
			// Only expired short-lived queue metadata is pruned. No application content is touched.
			await store.run('DELETE FROM ' + table + ' WHERE ' + expires + ' <= ' + store.ph(1), [
				Math.floor(at / 1000)
			]);
			const { rows } = await store.run(
				'SELECT * FROM ' +
					table +
					' WHERE ' +
					due +
					' <= ' +
					store.ph(1) +
					' ORDER BY ' +
					due +
					' ASC LIMIT 32',
				[at]
			);
			for (let i = 0; i < rows.length; i += 4) {
				if (this.shutdown.signal.aborted) return;
				await Promise.all(
					rows.slice(i, i + 4).map((row) => this.check(row).catch(() => this.options.onFailure()))
				);
			}
		} catch {
			this.options.onFailure();
		} finally {
			this.busy = false;
		}
	}

	private async check(row: Row) {
		const { store, member, title, send } = this.options;
		const watch = parse(row);
		const id = String(row.id);
		const lease = { id, dueAt: Date.now() + LEASE_MS };
		if ((await store.update(TABLE, { dueAt: lease.dueAt }, { id, dueAt: row.dueAt })) !== 1) return;
		const grant = await this.options.grant(watch);
		if (binding(grant, watch) !== id) throw new Error('company_title_unavailable');
		const { source, revision, observedAt, expiresAt } = watch;
		if (row.state === 'watch') {
			let valid = false;
			try {
				if (await member(watch)) {
					const current = await titlePreview(grant, title(source), revision, source);
					valid = current.title !== null && proof(current.approval) === watch.proof;
				}
			} catch {
				// A source we cannot verify must not stay shared.
				this.options.onFailure();
			}
			if (valid) {
				await store.update(TABLE, { dueAt: Date.now() + INTERVAL_MS }, lease);
				return;
			}
			// Persist before sending. If the receiver times out, retry this same null
			// revision even if the source becomes visible again before the next check.
			if ((await store.update(TABLE, { state: 'retract' }, lease)) !== 1) return;
		}
		const remaining = Math.min(lease.dueAt, expiresAt * 1000) - Date.now();
		if (remaining <= 0) return;
		// Check the durable claim after each grant refresh. A replica with a faster
		// clock may already have reclaimed or completed this withdrawal.
		const ownsLease = async () => {
			const { rows } = await store.run(
				`SELECT ${store.q('id')} FROM ${store.q(TABLE)} WHERE ${store.q('id')} = ${store.ph(1)} ` +
					`AND ${store.q('dueAt')} = ${store.ph(2)} AND ${store.q('state')} = ${store.ph(3)}`,
				[id, lease.dueAt, 'retract']
			);
			return rows.length === 1 && Date.now() < lease.dueAt && binding(grant, watch) === id;
		};
		try {
			await retractTitle(
				() => this.options.grant(watch),
				grant,
				source,
				revision,
				observedAt,
				expiresAt,
				send,
				AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(Math.min(8000, remaining))]),
				ownsLease
			);
		} catch (error) {
			// A later approved revision already occupies this number or a greater one.
			if (!(error instanceof StaleApproval)) throw error;
		}
		await store.update(TABLE, { state: 'done', dueAt: expiresAt * 1000 }, lease);
	}
}
