import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { approvedTitle, consultationSettings, type ConsultationGrant, type TitleSource } from './consultation';
import { TitleWatch } from './title-watch';

const dbs: DatabaseSync[] = [];
const table = 'ever_connect_title_watch';
const input = (values: unknown[]) => values as SQLInputValue[];
type Row = Record<string, unknown>;

// Use real SQLite compare-and-swap updates to exercise process handoff and concurrent claims.
function fixture(source: TitleSource = 'evidence') {
	const db = new DatabaseSync(':memory:');
	dbs.push(db);
	db.exec(
		'CREATE TABLE ' +
			table +
			' (id TEXT PRIMARY KEY, tenantId TEXT, organizationId TEXT, memberId TEXT, ' +
			'source TEXT, proof TEXT, revision INTEGER, observedAt INTEGER, expiresAt INTEGER, dueAt INTEGER, state TEXT)'
	);
	const store = {
		q: (key: string) => '"' + key + '"',
		ph: () => '?',
		async run(sql: string, values: unknown[]) {
			return { rows: db.prepare(sql).all(...input(values)) };
		},
		async insertIgnore(name: string, row: Row) {
			return (
				db
					.prepare(
						'INSERT OR IGNORE INTO ' +
							name +
							' (' +
							Object.keys(row).join(',') +
							') VALUES (' +
							Object.keys(row)
								.map(() => '?')
								.join(',') +
							')'
					)
					.run(...input(Object.values(row))).changes === 1
			);
		},
		async update(name: string, row: Row, where: Row) {
			const eq = (r: Row) => Object.keys(r).map((k) => k + '=?');
			return Number(
				db
					.prepare('UPDATE ' + name + ' SET ' + eq(row).join(',') + ' WHERE ' + eq(where).join(' AND '))
					.run(...input([...Object.values(row), ...Object.values(where)])).changes
			);
		}
	};
	const feed = {
		org: 'company-a',
		consentRef: 'approved',
		roles: ['editor'],
		expiresAt: Math.floor(Date.now() / 1000) + 600
	};
	const grant: ConsultationGrant = {
		tenantId: 'tenant',
		organizationId: 'org',
		memberId: 'member',
		instanceId: 'install',
		linkId: 'link-a',
		platformOrigin: 'https://issuer.example',
		apiOrigin: 'https://si.example',
		everOrgId: feed.org,
		credential: 'c'.repeat(40),
		consentRef: 'approved',
		sources: ['gauzy'],
		expiresAt: feed.expiresAt,
		evidence: { ...feed, credential: 'e'.repeat(40), articleId: '11111111-1111-4111-8111-111111111111' },
		documents: {
			...feed,
			credential: 'd'.repeat(40),
			documentId: '22222222-2222-4222-8222-222222222222',
			contentRevision: 5
		}
	};
	const refresh = jest.fn(async () => grant);
	const read = jest.fn(async (): Promise<string | null> => 'Reviewed handbook');
	const send = jest.fn(async (_url: string, _args: RequestInit) => Response.json({ accepted: true }));
	const member = jest.fn(async () => true);
	const failure = jest.fn();
	const transport = send as unknown as typeof fetch;
	const worker = () =>
		new TitleWatch({ store, grant: refresh, title: () => read, member, send: transport, onFailure: failure });
	const watch = worker();
	const publish = async () => {
		const preview = await approvedTitle(refresh, read, transport, undefined, source);
		if (!('approval' in preview)) throw new Error();
		await approvedTitle(
			refresh,
			read,
			transport,
			{ action: 'publish', approval: preview.approval },
			source,
			watch.register
		);
		return preview.approval;
	};
	const run = async (ms = 5100) => {
		jest.advanceTimersByTime(ms);
		await watch.tick();
	};
	const payload = (i: number) => JSON.parse(String(send.mock.calls[i][1].body));
	const rows = () => db.prepare('SELECT * FROM ' + table).all();
	return { grant, refresh, db, send, member, read, store, watch, worker, publish, run, rows, payload, failure };
}

describe('short-lived Company SI title monitoring', () => {
	beforeEach(() => {
		jest.useFakeTimers({ now: 1800000000000 });
	});
	afterEach(() => {
		jest.useRealTimers();
		for (const db of dbs.splice(0)) db.close();
	});

	it('requires the exact switch and both connection and consultation', () => {
		const env = {
			EVER_CONNECT_ENABLED: 'true',
			GAUZY_SI_CHAT_ENABLED: 'true',
			GAUZY_SI_CHAT_BINDINGS_FILE: __filename
		};
		for (const value of [undefined, 'True', '1', 'true']) {
			expect(
				consultationSettings({ ...env, GAUZY_SI_TITLE_WITHDRAWALS_ENABLED: value })?.watchTitles === true
			).toBe(value === 'true');
		}
		expect(
			consultationSettings({ ...env, EVER_CONNECT_ENABLED: 'false', GAUZY_SI_TITLE_WITHDRAWALS_ENABLED: 'true' })
		).toBeNull();
	});

	it.each(['evidence', 'documents'] as const)(
		'rechecks %s and retracts once after restart without keeping text or authority',
		async (source) => {
			const f = fixture(source);
			const approval = await f.publish();
			const stored = JSON.stringify(f.rows());
			for (const value of [
				'Reviewed handbook',
				f.grant.credential,
				f.grant[source]!.credential,
				approval,
				approval.split('.')[1],
				f.grant.apiOrigin
			]) {
				expect(stored).not.toContain(value);
			}
			await f.run();
			expect(f.send).toHaveBeenCalledTimes(1);
			f.watch.stop();
			f.read.mockResolvedValue(null);
			jest.advanceTimersByTime(5100);
			await Promise.all([f.worker().tick(), f.worker().tick()]);
			expect(f.send).toHaveBeenCalledTimes(2);
			expect(f.payload(1)).toEqual({ ...f.payload(0), text: null, revision: f.payload(0).revision + 1 });
			expect(f.send.mock.calls[1][1].headers).toHaveProperty(
				'Authorization',
				'Bearer ' + f.grant[source]!.credential
			);
			expect(f.rows()[0].state).toBe('done');
			jest.advanceTimersByTime(301000);
			await f.worker().tick();
			expect(f.rows()).toEqual([]);
			expect(f.failure).not.toHaveBeenCalled();
		}
	);

	it('survives a lost publish acknowledgement, then keeps the withdrawal sticky after a failed attempt', async () => {
		const f = fixture();
		f.send.mockRejectedValueOnce(new Error('ack lost'));
		await expect(f.publish()).rejects.toThrow();
		f.member.mockResolvedValue(false);
		f.send.mockRejectedValueOnce(new Error('unavailable'));
		await f.run();
		expect(f.rows()[0].state).toBe('retract');
		f.member.mockResolvedValue(true);
		await f.run(16000);
		expect(f.payload(1).text).toBeNull();
		expect(f.payload(2)).toEqual(f.payload(1));
		expect(f.rows()[0].state).toBe('done');
		expect(f.failure).toHaveBeenCalledTimes(1);
	});

	it.each(['claim', 'dispatch'])('does not send after the lease expires during the %s check', async (phase) => {
		const f = fixture();
		await f.publish();
		f.member.mockResolvedValue(false);
		f.send.mockRejectedValueOnce(new Error('ack lost'));
		await f.run();
		expect(f.rows()[0].state).toBe('retract');
		if (phase === 'dispatch') f.refresh.mockResolvedValueOnce(f.grant);
		let completedByOther = false;
		f.refresh.mockImplementationOnce(async () => {
			// A second claimant finishes while this replica is waiting for authority.
			jest.advanceTimersByTime(15001);
			await f.worker().tick();
			completedByOther = f.rows()[0].state === 'done';
			return f.grant;
		});
		await f.run(15001);
		expect(completedByOther).toBe(true);
		expect(f.rows()[0].state).toBe('done');
		expect(f.send).toHaveBeenCalledTimes(3);
		expect(f.payload(2)).toEqual(f.payload(1));
	});

	it('does not withdraw after the title expires during the final refresh', async () => {
		const f = fixture('documents');
		await f.publish();
		f.member.mockResolvedValue(false);
		f.refresh.mockResolvedValueOnce(f.grant).mockImplementationOnce(async () => {
			jest.advanceTimersByTime(100);
			return f.grant;
		});
		await f.run(299900);
		expect(Date.now()).toBe(f.payload(0).expires_at * 1000);
		expect(f.send).toHaveBeenCalledTimes(1);
	});

	it('refuses a replaced lease even when this replica still sees time remaining', async () => {
		const f = fixture();
		await f.publish();
		f.member.mockResolvedValue(false);
		f.refresh.mockResolvedValueOnce(f.grant).mockImplementationOnce(async () => {
			f.db.prepare('UPDATE ' + table + ' SET dueAt=dueAt+1000').run();
			return f.grant;
		});
		await f.run();
		expect(f.send).toHaveBeenCalledTimes(1);
		expect(f.rows()[0].state).toBe('retract');
		await f.run(16001);
		expect(f.rows()[0].state).toBe('done');
		expect(f.send).toHaveBeenCalledTimes(2);
	});

	it('refuses withdrawal when a source reader mutates the bound grant in place', async () => {
		const f = fixture();
		await f.publish();
		f.read.mockImplementationOnce(async () => {
			f.grant.apiOrigin = 'https://other.example';
			return null;
		});
		await f.run();
		expect(f.send).toHaveBeenCalledTimes(1);
		expect(f.rows()[0].state).toBe('retract');
		f.grant.apiOrigin = 'https://si.example';
		await f.run(15001);
		expect(f.send).toHaveBeenCalledTimes(2);
		expect(f.payload(1).text).toBeNull();
	});

	it('does not replace a later approval and does not send its unreviewed title', async () => {
		const f = fixture();
		await f.publish();
		f.read.mockResolvedValue('Changed document');
		jest.advanceTimersByTime(10);
		await f.publish();
		f.send.mockResolvedValueOnce(new Response(null, { status: 409 }));
		await f.run();
		expect(f.send).toHaveBeenCalledTimes(3);
		expect(f.payload(2).revision).toBeLessThan(f.payload(1).revision);
		expect(f.payload(2).text).toBeNull();
		await f.run(16000);
		expect(f.send).toHaveBeenCalledTimes(3);
		expect(f.failure).not.toHaveBeenCalled();
	});

	it.each(['recipient', 'credential', 'link', 'scope', 'proof'] as const)(
		'does not send on changed %s',
		async (change) => {
			const f = fixture();
			await f.publish();
			f.read.mockResolvedValue(null);
			if (change === 'recipient') f.grant.apiOrigin = 'https://other.example';
			if (change === 'credential') f.grant.evidence!.credential = 'f'.repeat(40);
			if (change === 'link') f.grant.linkId = 'link-b';
			if (change === 'scope') f.grant.everOrgId = 'company-b';
			if (change === 'proof') f.db.prepare('UPDATE ' + table + ' SET proof=?').run('0'.repeat(64));
			await f.run();
			expect(f.send).toHaveBeenCalledTimes(1);
			expect(f.failure).toHaveBeenCalledTimes(1);
		}
	);

	it('refuses to publish if registration fails and sends no renewal when the queue expires', async () => {
		const f = fixture();
		jest.spyOn(f.store, 'insertIgnore').mockRejectedValueOnce(new Error('no queue'));
		await expect(f.publish()).rejects.toThrow();
		expect(f.send).not.toHaveBeenCalled();
		await f.publish();
		f.read.mockResolvedValue(null);
		await f.run(301000);
		expect(f.rows()).toEqual([]);
		expect(f.send).toHaveBeenCalledTimes(1);
	});

	it('stops scheduled checks with the module and revokes an unreadable source', async () => {
		const f = fixture('documents');
		await f.publish();
		f.read.mockRejectedValue(new Error('source unavailable'));
		f.watch.start();
		await jest.advanceTimersByTimeAsync(5100);
		expect(f.payload(1).text).toBeNull();
		f.watch.stop();
		expect(jest.getTimerCount()).toBe(0);
	});
});
