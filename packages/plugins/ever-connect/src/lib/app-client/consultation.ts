import { createHash, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type {
	ICompanyConsultation,
	ICompanyProfileSelection,
	ICompanyProfiles,
	ICompanyTitlePreview
} from '@gauzy/contracts';

type Env = Record<string, string | undefined>;
export interface ConsultationSettings {
	file: string;
	allowLoopback: boolean;
	profiles?: boolean;
	evidence?: boolean;
	documents?: boolean;
	watchTitles?: boolean;
	sdkTokens?: boolean;
}

export interface ConsultationScope {
	tenantId: string;
	organizationId: string;
	instanceId: string;
	linkId: string;
	memberId: string;
	everOrgId: string;
}

interface Approval {
	org: string;
	credential: string;
	consentRef: string;
	expiresAt: number;
}

interface TitleApproval extends Approval {
	articleId: string;
	roles: string[];
}

interface DocumentApproval extends Approval {
	documentId: string;
	contentRevision: number;
	roles: string[];
}

export type TitleSource = 'evidence' | 'documents';

export interface ConsultationGrant extends ConsultationScope {
	platformOrigin: string;
	apiOrigin: string;
	credential: string;
	consentRef: string;
	sources: string[];
	expiresAt: number;
	administration?: Approval;
	evidence?: TitleApproval;
	documents?: DocumentApproval;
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
	return {
		file,
		allowLoopback: env.NODE_ENV === 'test' || env.NODE_ENV === 'development',
		profiles: env.GAUZY_SI_PROFILES_ENABLED === 'true',
		evidence: env.GAUZY_SI_EVIDENCE_ENABLED === 'true',
		documents: env.GAUZY_SI_DOCS_ENABLED === 'true',
		...(env.GAUZY_SI_SDK_TOKENS_ENABLED === 'true' ? { sdkTokens: true } : {}),
		...(env.GAUZY_SI_TITLE_WITHDRAWALS_ENABLED === 'true' ? { watchTitles: true } : {})
	};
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
	const credentials = rows.flatMap((r) => [
		r.credential,
		r.administration?.credential,
		r.evidence?.credential,
		r.documents?.credential
	]);
	const unique = (value: string) => credentials.filter((c) => c === value).length === 1;
	check(unique(row.credential));
	check(
		Array.isArray(row.sources) &&
			row.sources.length > 0 &&
			row.sources.every((s) => typeof s === 'string' && ID.test(s))
	);
	check(Number.isSafeInteger(row.expiresAt) && row.expiresAt > now());
	const valid = (approval?: Approval) =>
		approval?.org === scope.everOrgId &&
		typeof approval.credential === 'string' &&
		/^[\x21-\x7e]{32,4096}$/.test(approval.credential) &&
		unique(approval.credential) &&
		typeof approval.consentRef === 'string' &&
		ID.test(approval.consentRef) &&
		Number.isSafeInteger(approval.expiresAt) &&
		approval.expiresAt > now();
	const administration = settings.profiles && valid(row.administration) ? row.administration : undefined;
	const allowed = (feed: TitleApproval | DocumentApproval) =>
		valid(feed) &&
		row.sources.includes('gauzy') &&
		Array.isArray(feed.roles) &&
		feed.roles.length > 0 &&
		feed.roles.length <= 64 &&
		new Set(feed.roles).size === feed.roles.length &&
		feed.roles.every((r) => typeof r === 'string' && ID.test(r));
	const help = row.evidence;
	const doc = row.documents;
	const evidence =
		settings.evidence && help && allowed(help) && typeof help.articleId === 'string' && RUN.test(help.articleId)
			? help
			: undefined;
	const documents =
		settings.documents &&
		doc &&
		allowed(doc) &&
		typeof doc.documentId === 'string' &&
		RUN.test(doc.documentId) &&
		Number.isSafeInteger(doc.contentRevision) &&
		doc.contentRevision > 0
			? doc
			: undefined;
	return { ...row, ...scope, administration, evidence, documents };
}

type Refresh = () => Promise<ConsultationGrant>;

export class StaleApproval extends Error {}
export class DeniedApproval extends Error {}

/** Keep all authenticated egress in this transport. Each operation has its own credential and fixed destination. */
async function manage(
	refresh: Refresh,
	grant: ConsultationGrant,
	send: typeof fetch | undefined,
	signal: AbortSignal,
	operation: 'profiles' | TitleSource,
	body?: unknown,
	beforeSend?: () => Promise<void>
) {
	const profiles = operation === 'profiles';
	const approval = operation === 'profiles' ? grant.administration : grant[operation];
	if (!approval) throw new Error('company_consultation_unavailable');
	const url = profiles
		? grant.platformOrigin + '/v1/inference/organizations/' + encodeURIComponent(grant.everOrgId)
		: grant.apiOrigin + '/v1/ingest/deliveries';
	const transport = send ?? globalThis.fetch;
	const payload = body ? JSON.stringify(body) : undefined;
	const submit = async () => {
		check(JSON.stringify(await refresh()) === JSON.stringify(grant));
		if (beforeSend) await beforeSend();
		check(approval.org === grant.everOrgId && approval.expiresAt > now() && grant.expiresAt > now());
		signal.throwIfAborted();
		return transport(url, {
			method: profiles ? (body ? 'PUT' : 'GET') : 'POST',
			signal,
			redirect: 'error',
			credentials: 'omit',
			cache: 'no-store',
			headers: { Authorization: 'Bearer ' + approval.credential, 'Content-Type': 'application/json' },
			...(payload ? { body: payload } : {})
		});
	};
	let response = await submit();
	if (!profiles && response.status === 422) {
		// Only an explicit pre-write clock refusal allows a single retry. Reuse the same
		// bytes, grant and deadline, and re-read the source before the second attempt.
		const seconds = response.headers.get('retry-after');
		const reason = await json(response, 422);
		check(reason.code === 'future_observation' && (seconds === '1' || seconds === '2' || seconds === '3'));
		// Retry-After is a minimum. Leave two seconds for clock corrections during
		// the wait, still bounded by the original eight-second signal.
		await wait((Number(seconds) + 2) * 1000, undefined, { signal });
		response = await submit();
	}
	if (response.status === 409) {
		await response.body?.cancel();
		throw new StaleApproval();
	}
	if (response.status === 403) {
		await response.body?.cancel();
		throw new DeniedApproval();
	}
	const data = await json(response, 200);
	check(JSON.stringify(await refresh()) === JSON.stringify(grant));
	return data;
}

interface Selection {
	links: string[];
	profiles: { scope: string; profile: string }[];
}

function selection(value: unknown): Selection {
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new Error('company_consultation_unavailable');
	const data = value as Selection;
	check(Array.isArray(data.links) && Array.isArray(data.profiles));
	check(data.links.every((link) => typeof link === 'string' && ID.test(link)));
	const profiles = data.profiles.map(({ scope, profile }) => {
		check(
			typeof scope === 'string' &&
				scope.length > 0 &&
				scope.length <= 200 &&
				typeof profile === 'string' &&
				ID.test(profile)
		);
		return { scope, profile };
	});
	return { profiles, links: data.links };
}

function catalog(data: Record<string, unknown>, grant: ConsultationGrant) {
	const { revision, policy } = data;
	check(data.org === undefined || data.org === grant.everOrgId);
	check(typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0);
	check(typeof policy === 'string' && /^[a-f0-9]{64}$/.test(policy));
	const available = selection(data.available);
	const selected = selection(data.selected);
	const scope = 'company:' + grant.everOrgId;
	check(available.links.includes(grant.linkId));
	check(
		selected.links.every((link) => available.links.includes(link)) &&
			selected.profiles.every((p) =>
				available.profiles.some((a) => a.scope === p.scope && a.profile === p.profile)
			)
	);
	const company = (s: Selection) => s.profiles.filter((p) => p.scope === scope).map((p) => p.profile);
	return {
		selected,
		scope,
		view: {
			revision,
			policy,
			enabled: selected.links.includes(grant.linkId),
			available: company(available),
			profiles: company(selected)
		}
	};
}

/** Compare-and-swap against a fresh server selection. Never accept link IDs or scopes from the browser. */
export async function companyProfiles(
	refresh: Refresh,
	send: typeof fetch | undefined,
	change?: ICompanyProfileSelection
): Promise<ICompanyProfiles> {
	const grant = await refresh();
	const signal = AbortSignal.timeout(8000);
	const { view, selected, scope } = catalog(await manage(refresh, grant, send, signal, 'profiles'), grant);
	if (!change) return view;
	if (change.revision !== view.revision || change.policy !== view.policy) throw new StaleApproval();
	check(
		typeof change.enabled === 'boolean' &&
			Array.isArray(change.profiles) &&
			new Set(change.profiles).size === change.profiles.length
	);
	if (!change.profiles.every((p) => view.available.includes(p))) throw new DeniedApproval();
	selected.links = selected.links.filter((link) => link !== grant.linkId);
	if (change.enabled) {
		selected.links.push(grant.linkId);
		selected.profiles = selected.profiles
			.filter((p) => p.scope !== scope)
			.concat(change.profiles.map((profile) => ({ scope, profile })));
	}
	const result = await manage(refresh, grant, send, signal, 'profiles', {
		revision: view.revision,
		policy: view.policy,
		selected
	});
	const next = catalog(result, grant).view;
	check(next.revision > view.revision && next.policy === view.policy && next.enabled === change.enabled);
	return next;
}

export type ReadTitle = (grant: ConsultationGrant, recordId: string) => Promise<string | null>;

export async function titlePreview(
	grant: ConsultationGrant,
	read: ReadTitle,
	revision: number,
	source: TitleSource
): Promise<ICompanyTitlePreview> {
	const feed = grant[source];
	check(feed);
	const raw = await read(grant, source === 'documents' ? grant.documents!.documentId : grant.evidence!.articleId);
	const title =
		raw &&
		raw.trim() === raw &&
		raw.length <= 160 &&
		/^[\p{L}\p{M}\p{N} ()?!,.'’–-]+$/u.test(raw) &&
		!/(?:https?|www\.|bearer|password|credential|secret|token|api[ -]?key|[a-z\d]{24})/i.test(raw)
			? raw
			: null;
	const digest = createHmac('sha256', feed.credential)
		.update(
			JSON.stringify([
				source,
				grant.tenantId,
				grant.organizationId,
				grant.everOrgId,
				grant.memberId,
				grant.linkId,
				grant.instanceId,
				grant.apiOrigin,
				grant.platformOrigin,
				grant.credential,
				grant.sources,
				grant.consentRef,
				grant.expiresAt,
				feed,
				revision,
				title
			])
		)
		.digest('hex');
	return { title, roles: feed.roles, approval: String(revision) + '.' + digest };
}

export type RegisterTitle = (
	grant: ConsultationGrant,
	source: TitleSource,
	approval: string,
	observedAt: number,
	expiresAt: number
) => Promise<void>;

function delivery(
	grant: ConsultationGrant,
	source: TitleSource,
	revision: number,
	observedAt: number,
	expiresAt: number,
	text: string | null
) {
	const feed = grant[source];
	check(feed);
	return {
		source: 'gauzy',
		kind: source === 'documents' ? 'docs-title' : 'help-center-title',
		record_id: source === 'documents' ? 'doc-' + grant.documents!.documentId : grant.evidence!.articleId,
		revision,
		observed_at: observedAt,
		expires_at: expiresAt,
		roles: feed.roles,
		text
	};
}

/** The next integer is the only tombstone that cannot supersede a later approval. */
export async function retractTitle(
	refresh: Refresh,
	grant: ConsultationGrant,
	source: TitleSource,
	revision: number,
	observedAt: number,
	expiresAt: number,
	send: typeof fetch | undefined,
	signal: AbortSignal,
	ownsLease: () => Promise<boolean>
): Promise<void> {
	const result = await manage(
		() => withinDeadline(refresh, signal),
		grant,
		send,
		signal,
		source,
		delivery(grant, source, revision + 1, observedAt, expiresAt, null),
		async () => {
			// A grant refresh or clock retry may outlive this claim or the title itself.
			check((await withinDeadline(ownsLease, signal)) && now() < expiresAt);
		}
	);
	check(result.accepted === true);
}

/** Publish only an exact, freshly approved title. A withdrawal needs no surviving article row. */
export async function approvedTitle(
	refresh: Refresh,
	read: ReadTitle,
	send: typeof fetch | undefined,
	change?: { action: 'publish' | 'withdraw'; approval: string },
	source: TitleSource = 'evidence',
	register?: RegisterTitle
): Promise<ICompanyTitlePreview | { accepted: true }> {
	// One deadline covers approval, registration and both attempts. A late store
	// result must never resume delivery, even if the driver cannot cancel its query.
	const signal = AbortSignal.timeout(8000);
	const grant = await withinDeadline(refresh, signal);
	// Readers and registration receive the original object. A fresh lookup can
	// still match the approved data while that live object has changed in place.
	const reviewedGrant = JSON.stringify(grant);
	const refreshGrant = async () => {
		const current = await withinDeadline(refresh, signal);
		check(JSON.stringify(current) === reviewedGrant && JSON.stringify(grant) === reviewedGrant);
		return current;
	};
	const feed = grant[source];
	check(feed);
	const revision = change ? Number(change.approval.split('.')[0]) : Date.now();
	if (!Number.isSafeInteger(revision) || revision > Date.now() || Date.now() - revision > 60000)
		throw new StaleApproval();
	const readPreview = () => withinDeadline(() => titlePreview(grant, read, revision, source), signal);
	const preview = await readPreview();
	if (!change) {
		await refreshGrant();
		return preview;
	}
	if (change.approval !== preview.approval) throw new StaleApproval();
	check(JSON.stringify(grant) === reviewedGrant);
	check(change.action === 'withdraw' || (change.action === 'publish' && preview.title));
	const observed = now();
	const expiresAt = Math.min(grant.expiresAt, feed.expiresAt, observed + 300);
	let registered = false;
	const result = await manage(
		refreshGrant,
		grant,
		send,
		signal,
		source,
		delivery(grant, source, revision, observed, expiresAt, change.action === 'withdraw' ? null : preview.title),
		async () => {
			// Only register after the current reviewer and grant have been checked. Persist before
			// HTTP so an uncertain delivery still gets rechecked. Never create a second obligation on retry.
			if (change.action === 'publish' && register && !registered) {
				await withinDeadline(() => register(grant, source, preview.approval, observed, expiresAt), signal);
				registered = true;
				await refreshGrant();
			}
			if (change.action === 'publish') {
				// The page can become private during authorization. In turn, the link, member or
				// approval can change during the source read, including on a clock retry.
				const current = await readPreview();
				if (current.approval !== change.approval) throw new StaleApproval();
				await refreshGrant();
			}
			if (Date.now() - revision > 60000 || Date.now() < revision) throw new StaleApproval();
		}
	);
	check(result.accepted === true);
	return { accepted: true };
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

export type ConsultationIssuer = (
	grant: ConsultationGrant,
	transport: typeof fetch,
	signal: AbortSignal
) => Promise<unknown>;

// The store may have no native cancellation hook. Release the caller even if
// a late operation never settles. Neither a late resolution nor a rejection can resume it.
async function withinDeadline<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
	signal.throwIfAborted();
	let abort: () => void;
	const cancelled = new Promise<never>((_, reject) => {
		abort = () => reject(signal.reason);
		signal.addEventListener('abort', abort, { once: true });
	});
	try {
		return await Promise.race([operation(), cancelled]);
	} finally {
		signal.removeEventListener('abort', abort!);
	}
}

/** A one-shot, explicit consultation. No tool loop, stored transcript or provider fallback. */
export async function consult(
	refresh: () => Promise<ConsultationGrant>,
	question: string,
	requestId: string,
	send: typeof fetch | undefined,
	signal: AbortSignal,
	conversationId?: string,
	cancelGrant: Refresh = refresh,
	issue?: ConsultationIssuer
): Promise<ICompanyConsultation> {
	const grant = await withinDeadline(refresh, signal);
	const transport = send ?? globalThis.fetch;
	const unchanged = async () => {
		const current = await withinDeadline(refresh, signal);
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
	signal.throwIfAborted();
	const result = issue
		? await issue(grant, transport, signal)
		: await invoke(
				grant.platformOrigin +
					'/v1/instances/me/tenant-links/' +
					encodeURIComponent(grant.linkId) +
					'/si-app-tokens',
				grant.credential,
				200,
				{ person: { local: { member_id: grant.memberId } }, scopes: ['si:ask'] }
			);
	if (result === null || typeof result !== 'object' || Array.isArray(result)) {
		throw new Error('company_consultation_unavailable');
	}
	const keys = Object.keys(result);
	check(keys.length === 3 && ['api_url', 'expires_at', 'token'].every((name) => keys.includes(name)));
	const issued = result as Record<string, unknown>;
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
	check(exp > now());
	const key = createHash('sha256')
		.update(
			JSON.stringify([
				grant.instanceId,
				grant.tenantId,
				grant.organizationId,
				grant.linkId,
				grant.memberId,
				grant.sources,
				grant.consentRef,
				conversationId,
				requestId
			])
		)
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
			void cancelGrant()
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
