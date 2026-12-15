import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { ICompanyConsultation } from '@gauzy/contracts';

type Env = Record<string, string | undefined>;
export interface ConsultationSettings {
	file: string;
	allowLoopback: boolean;
}

export interface ConsultationScope {
	tenantId: string;
	organizationId: string;
	instanceId: string;
	linkId: string;
	memberId: string;
}

export interface ConsultationGrant extends ConsultationScope {
	platformOrigin: string;
	apiOrigin: string;
	credential: string;
	consentRef: string;
	sources: string[];
	expiresAt: number;
}

export function consultationSettings(env: Env): ConsultationSettings | null {
	const file = env.GAUZY_SI_CHAT_BINDINGS_FILE;
	if (
		env.EVER_CONNECT_ENABLED !== 'true' ||
		env.GAUZY_SI_CHAT_ENABLED !== 'true' ||
		env.GAUZY_AI_CHAT_ENABLED?.trim().toLowerCase() === 'false' ||
		!file ||
		!isAbsolute(file)
	)
		return null;
	return { file, allowLoopback: env.NODE_ENV === 'test' || env.NODE_ENV === 'development' };
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/;
const RUN = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const now = () => Math.floor(Date.now() / 1000);

function check(condition: unknown): asserts condition {
	if (!condition) throw new Error('company_consultation_unavailable');
}

function origin(value: string, local: boolean): boolean {
	const parsed = new URL(value);
	return (
		parsed.origin === value &&
		(parsed.protocol === 'https:' ||
			(local && parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)))
	);
}

/** A read-only operator mount with one scoped service credential per explicitly approved link. */
export async function currentGrant(
	settings: ConsultationSettings,
	scope: ConsultationScope
): Promise<ConsultationGrant> {
	const bytes = await readFile(settings.file);
	check(bytes.length <= 1024 * 1024);
	const rows: Omit<ConsultationGrant, 'memberId'>[] = JSON.parse(bytes.toString('utf8'));
	check(Array.isArray(rows) && rows.length <= 1024);
	const matches = rows.filter(
		(row) =>
			row.tenantId === scope.tenantId &&
			row.organizationId === scope.organizationId &&
			row.instanceId === scope.instanceId &&
			row.linkId === scope.linkId
	);
	check(matches.length === 1);
	const row = matches[0];
	check(Object.values(scope).every((value) => typeof value === 'string' && ID.test(value)));
	check(typeof row.consentRef === 'string' && ID.test(row.consentRef));
	check(origin(row.platformOrigin, settings.allowLoopback) && origin(row.apiOrigin, settings.allowLoopback));
	check(typeof row.credential === 'string' && /^[\x21-\x7e]{32,4096}$/.test(row.credential));
	check(!rows.some((other) => other !== row && other.credential === row.credential));
	check(
		Array.isArray(row.sources) &&
			row.sources.length > 0 &&
			row.sources.every((s) => typeof s === 'string' && ID.test(s))
	);
	check(Number.isSafeInteger(row.expiresAt) && row.expiresAt > now());
	return { ...row, ...scope };
}

async function json(response: Response, expected: number): Promise<Record<string, unknown>> {
	check(response.status === expected && !response.redirected && response.body);
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			size += value.length;
			check(size <= 65536);
			chunks.push(value);
		}
	} finally {
		await reader.cancel();
	}
	const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
	check(data && typeof data === 'object' && !Array.isArray(data));
	return data;
}

function project(data: Record<string, unknown>, grant: ConsultationGrant): ICompanyConsultation {
	check(Array.isArray(data.evidence) && data.evidence.length <= 50);
	const evidence = data.evidence.map((item) => {
		check(typeof item.source === 'string' && grant.sources.includes(item.source));
		check(typeof item.record_id === 'string' && ID.test(item.record_id));
		check(Number.isSafeInteger(item.observed_at) && item.observed_at > 0 && item.observed_at <= now() + 60);
		return { source: item.source, recordId: item.record_id, observedAt: item.observed_at };
	});
	if (!evidence.length) return { answer: null, evidence: [] };
	check(typeof data.answer === 'string' && data.answer.trim() && data.answer.length <= 16000);
	return { answer: data.answer, evidence };
}

/** A one-shot, explicit consultation. No tool loop, stored transcript or provider fallback. */
export async function consult(
	refresh: () => Promise<ConsultationGrant>,
	question: string,
	requestId: string,
	send: typeof fetch | undefined,
	signal: AbortSignal
): Promise<ICompanyConsultation> {
	const grant = await refresh();
	const transport = send ?? globalThis.fetch;
	const unchanged = async () => {
		const current = await refresh();
		check(JSON.stringify(current) === JSON.stringify(grant));
		signal.throwIfAborted();
	};
	const invoke = async (url: string, token: string, expected: number, body?: unknown, key?: string) => {
		signal.throwIfAborted();
		return json(
			await transport(url, {
				method: body ? 'POST' : 'GET',
				signal,
				redirect: 'error',
				credentials: 'omit',
				cache: 'no-store',
				headers: {
					Authorization: 'Bearer ' + token,
					'Content-Type': 'application/json',
					...(key ? { 'Idempotency-Key': key } : {})
				},
				...(body ? { body: JSON.stringify(body) } : {})
			}),
			expected
		);
	};
	check(typeof question === 'string' && question.trim() && question.length <= 4000 && ID.test(requestId));
	const issued = await invoke(
		grant.platformOrigin + '/v1/instances/me/tenant-links/' + encodeURIComponent(grant.linkId) + '/si-app-tokens',
		grant.credential,
		200,
		{ person: { local: { member_id: grant.memberId } }, scopes: ['si:ask'] }
	);
	const token = issued.token;
	const exp = issued.expires_at;
	check(
		issued.api_url === grant.apiOrigin &&
			typeof token === 'string' &&
			/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token) &&
			token.length <= 8192
	);
	check(typeof exp === 'number' && Number.isSafeInteger(exp) && exp > now() && exp <= now() + 300);
	await unchanged();
	const key = createHash('sha256')
		.update(JSON.stringify([grant.instanceId, grant.linkId, grant.memberId, requestId]))
		.digest('hex');
	const runs = grant.apiOrigin + '/v1/app-clients/runs';
	const started = await invoke(runs, token, 202, { input: question }, key);
	check(typeof started.run === 'string' && RUN.test(started.run));
	const url = runs + '/' + started.run;
	// Never follow a server-supplied stream URL. Stay within the same bounded request.
	try {
		for (let poll = 0; poll < 32; poll++) {
			await unchanged();
			check(exp > now());
			const result = await invoke(url, token, 200);
			check(result.run === started.run);
			if (result.status === 'completed') {
				await unchanged();
				check(exp > now());
				return project(result, grant);
			}
			check(result.status === 'running');
			await wait(250, undefined, { signal });
		}
		throw new Error('company_consultation_timeout');
	} finally {
		if (signal.aborted && exp > now()) {
			// A browser disconnect must never reuse its aborted signal for cancellation.
			void refresh()
				.then(async (current) => {
					if (JSON.stringify(current) !== JSON.stringify(grant) || exp <= now()) return;
					const stopped = await transport(url + '/stop', {
						method: 'POST',
						signal: AbortSignal.timeout(1000),
						redirect: 'error',
						credentials: 'omit',
						headers: { Authorization: 'Bearer ' + token }
					});
					await stopped.body?.cancel();
				})
				.catch(() => undefined);
		}
	}
}
