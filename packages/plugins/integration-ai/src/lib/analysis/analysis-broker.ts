import { randomBytes, randomUUID } from 'node:crypto';
import {
	assertImage,
	assertText,
	checked,
	currentPolicy,
	destination,
	exchange,
	type Grant,
	isId,
	isJob,
	isPurpose,
	only,
	type Outcome,
	PERMITTED,
	type Purpose,
	requireValid,
	type Scope,
	sha,
	signed,
	timestamp,
	validateResult
} from './analysis-wire';

export type Principal = Omit<Scope, 'employee'>;
export interface LiveAccess {
	load(scope: Scope, purpose: Purpose): Promise<{ profile?: string; version: string } | null>;
}
type Job = {
	grant: Grant;
	proof: string;
	version: string;
	policy: string;
	peer: string;
	state: 'queued' | 'reading' | 'running' | 'returning' | 'returned' | 'denied';
	fields?: Record<string, string>;
	result?: Outcome;
	handoff?: { hash: string; expiresAt: number; spent: boolean };
};

function inputs(body: Record<string, unknown>, purpose: Purpose, profile?: string): Record<string, string> {
	const base = ['purpose', 'employee', 'confirm'];
	requireValid(body.confirm === true);
	if (purpose === 'image') {
		only(body, [...base, 'image']);
		assertImage(body.image);
		return { image: body.image };
	}
	const screening = purpose === 'screening';
	only(body, [...base, 'brief', ...(screening ? ['question'] : [])]);
	assertText(body.brief, 2400);
	assertText(profile, 200);
	if (screening) {
		assertText(body.question, 500);
		return { brief: body.brief, profile, question: body.question };
	}
	return { brief: body.brief, profile };
}

/** Short-lived self-review inbox. Lost state denies access and never causes an automatic replay. */
export class AnalysisBroker {
	private readonly jobs = new Map<string, Job>();

	constructor(private readonly access: LiveAccess) {}

	private deny(row: Job) {
		row.state = 'denied';
		delete row.fields;
		delete row.result;
		delete row.handoff;
	}

	private async authorize(row: Job) {
		const { grant } = row;
		// A failed lookup grants no access. Keep already returned reviews retryable until expiry.
		let live: Awaited<ReturnType<LiveAccess['load']>>;
		try {
			live = await this.access.load(grant, grant.purpose);
		} catch {
			if (row.state !== 'returned' || timestamp() >= grant.exp) this.deny(row);
			throw new Error('Analysis unavailable');
		}
		try {
			requireValid(
				this.jobs.get(grant.job) === row &&
					timestamp() < grant.exp &&
					live !== null &&
					row.version === live.version &&
					row.peer === process.env.GAUZY_ANALYSIS_PEER_ORIGIN &&
					row.policy === sha(currentPolicy(grant, grant.purpose)) &&
					row.state !== 'denied'
			);
		} catch {
			this.deny(row);
			throw new Error('Analysis unavailable');
		}
	}

	async submit(principal: Principal, input: unknown) {
		if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Analysis unavailable');
		const body = input as Record<string, unknown>;
		requireValid(isPurpose(body.purpose) && isId(body.employee));
		const { employee, purpose } = body;
		const scope = { tenant: principal.tenant, org: principal.org, actor: principal.actor, employee };
		const policy = currentPolicy(scope, purpose);
		const policyHash = sha(policy);
		const origin = destination(process.env.GAUZY_ANALYSIS_PEER_ORIGIN);
		const live = await this.access.load(scope, purpose);
		// The roster lookup can outlive a policy change or a peer withdrawal.
		requireValid(
			live &&
				process.env.GAUZY_ANALYSIS_PEER_ORIGIN === origin &&
				sha(currentPolicy(scope, purpose)) === policyHash
		);
		const fields = inputs(body, purpose, live.profile);
		const iat = timestamp();
		const exp = Math.min(iat + 120, policy.expires);
		// Hold the slots until expiry even for denied jobs so failures cannot bypass the limit.
		requireValid(
			exp > iat &&
				this.jobs.size < 128 &&
				[...this.jobs.values()].filter(
					(row) => row.grant.employee === employee && row.grant.tenant === scope.tenant
				).length < 3
		);
		const job = randomUUID();
		const grant: Grant = {
			iss: 'gauzy',
			aud: 'gauzy-ai',
			...scope,
			job,
			purpose,
			resource: randomUUID(),
			fields: PERMITTED[purpose],
			revision: policy.revision,
			digest: sha(fields),
			prompt: 'review-' + purpose + '-1',
			schema: 1,
			iat,
			exp
		};
		const token = signed(grant, 'gauzy-analysis-grant');
		const row: Job = {
			grant,
			version: live.version,
			policy: policyHash,
			peer: origin,
			fields,
			proof: sha(token),
			state: 'queued'
		};
		this.jobs.set(job, row);
		setTimeout(
			() => {
				this.deny(row);
				this.jobs.delete(job);
			},
			Math.max(1, exp * 1000 - Date.now())
		).unref();
		try {
			const receipt = await exchange(origin + '/api/protected-analysis/jobs', {}, { grant: token }, exp, 2048);
			only(receipt, ['job', 'state']);
			requireValid(
				receipt.job === job &&
					(receipt.state === 'queued' ||
						receipt.state === 'running' ||
						(receipt.state === 'returned' && row.state === 'returned'))
			);
		} catch {
			this.deny(row);
			throw new Error('Analysis unavailable');
		}
		// The peer may have already returned the review. Only authorize can distinguish
		// an unavailable access store from a verified denial at this point.
		await this.authorize(row);
		return { job, state: row.state };
	}

	private check(action: 'read' | 'return', token: unknown, body: unknown) {
		only(body, action === 'read' ? ['job'] : ['job', 'result']);
		requireValid(isJob(body.job));
		const proof = checked(token, 'gauzy-analysis-proof');
		only(proof, ['iss', 'aud', 'job', 'grant', 'action', 'digest', 'iat']);
		const row = this.jobs.get(body.job);
		const now = timestamp();
		requireValid(
			row &&
				proof.iss === 'gauzy-ai' &&
				proof.aud === 'gauzy' &&
				proof.action === action &&
				proof.job === body.job &&
				proof.grant === row.proof &&
				proof.digest === sha(body) &&
				typeof proof.iat === 'number' &&
				Number.isSafeInteger(proof.iat) &&
				proof.iat >= Math.max(now - 30, row.grant.iat) &&
				proof.iat <= now &&
				now < row.grant.exp
		);
		return { row, body };
	}

	async read(token: unknown, input: unknown) {
		const { row } = this.check('read', token, input);
		requireValid(row.state === 'queued' && row.fields);
		// Consume before the first await. Concurrent callbacks cannot both read the sample.
		row.state = 'reading';
		await this.authorize(row);
		const fields = row.fields;
		delete row.fields;
		row.state = 'running';
		return { fields };
	}

	async write(token: unknown, input: unknown) {
		const { row, body } = this.check('return', token, input);
		requireValid(row.state === 'running');
		row.state = 'returning';
		try {
			validateResult(row.grant.purpose, body.result);
			await this.authorize(row);
			row.result = body.result;
			row.state = 'returned';
			return { job: row.grant.job, state: row.state };
		} catch {
			this.deny(row);
			throw new Error('Analysis unavailable');
		}
	}

	private owned(principal: Principal, id: string) {
		const row = this.jobs.get(id);
		requireValid(
			row &&
				principal.tenant === row.grant.tenant &&
				principal.org === row.grant.org &&
				principal.actor === row.grant.actor
		);
		return row;
	}

	private target(row: Job) {
		requireValid(row.state === 'returned' && row.result && process.env.GAUZY_REVIEW_HANDOFF_ENABLED === 'true');
		const { tenant, org, actor, employee, job, resource, revision } = row.grant;
		return {
			action: 'open-review' as const,
			tenant,
			org,
			actor,
			employee,
			job,
			resource,
			revision,
			version: sha([row.proof, row.version, row.result])
		};
	}

	private matchTarget(row: Job, value: unknown) {
		const target = this.target(row);
		only(value, Object.keys(target));
		requireValid(Object.entries(target).every(([key, v]) => value[key] === v));
		return target;
	}

	/** The employee's live, unclaimed review versions. No prompt or result is included. */
	async inbox(principal: Principal, employee: string) {
		const enabled = () =>
			process.env.GAUZY_ANALYSIS_ENABLED === 'true' && process.env.GAUZY_REVIEW_HANDOFF_ENABLED === 'true';
		requireValid(enabled() && isId(employee));
		const mine = [...this.jobs.values()].filter(
			({ grant, state, handoff }) =>
				state === 'returned' &&
				!handoff &&
				grant.tenant === principal.tenant &&
				grant.org === principal.org &&
				grant.actor === principal.actor &&
				grant.employee === employee
		);
		// At most three active jobs per employee. An inaccessible result must not hide a different authorized one.
		const permitted = await Promise.all(
			mine.map(async (row) => {
				try {
					await this.authorize(row);
					return row;
				} catch {
					return undefined;
				}
			})
		);
		requireValid(enabled());
		return {
			reviews: permitted
				.flatMap((row) => {
					if (!row || row.state !== 'returned' || row.handoff || row.grant.exp <= timestamp()) return [];
					const { purpose, exp } = row.grant;
					return [{ purpose, expiresAt: exp, target: this.target(row) }];
				})
				.reverse()
		};
	}

	async review(principal: Principal, id: string) {
		const row = this.owned(principal, id);
		await this.authorize(row);
		return {
			job: id,
			state: row.state,
			...(row.state === 'returned' ? { result: row.result } : {}),
			...(row.state === 'returned' && process.env.GAUZY_REVIEW_HANDOFF_ENABLED === 'true'
				? { target: this.target(row) }
				: {})
		};
	}

	/** The employee confirms the exact version already displayed in their private inbox. */
	async approveReview(principal: Principal, id: string, input: unknown) {
		only(input, ['target', 'confirm']);
		requireValid(input.confirm === true);
		const row = this.owned(principal, id);
		this.matchTarget(row, input.target);
		await this.authorize(row);
		const target = this.matchTarget(row, input.target);
		// Issue once, including under concurrent requests. A lost handoff is never retried.
		requireValid(!row.handoff);
		const nonce = randomBytes(32).toString('base64url');
		const expiresAt = Math.min(timestamp() + 30, row.grant.exp);
		requireValid(expiresAt > timestamp());
		row.handoff = { hash: sha(nonce), expiresAt, spent: false };
		return { target, nonce, expiresAt };
	}

	/** Only an authenticated owner can spend the ticket. This returns no generated content or command. */
	async openReview(principal: Principal, id: string, input: unknown) {
		only(input, ['target', 'nonce', 'expiresAt']);
		const row = this.owned(principal, id);
		this.matchTarget(row, input.target);
		const ticket = row.handoff;
		if (!ticket) throw new Error('Analysis unavailable');
		requireValid(
			!ticket.spent &&
				ticket.expiresAt === input.expiresAt &&
				timestamp() < ticket.expiresAt &&
				typeof input.nonce === 'string' &&
				/^[a-zA-Z0-9_-]{43}$/.test(input.nonce) &&
				sha(input.nonce) === ticket.hash
		);
		ticket.spent = true;
		await this.authorize(row);
		const target = this.matchTarget(row, input.target);
		requireValid(timestamp() < ticket.expiresAt);
		return { target, expiresAt: ticket.expiresAt, opened: true as const };
	}
}
