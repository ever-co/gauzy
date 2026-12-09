import { randomUUID } from 'node:crypto';
import { problem } from '../fixtures/identity-harness';
import { LINK_ID, LOOKUP_ENV, lookupHarness, LookupHarness } from '../fixtures/lookup-harness';
import { insert, seedTenant } from '../fixtures/test-db';
import { IntegrationHandlerRegistry } from '../integrations/integration-handler.registry';
import { gauzyIntegration } from '../integrations/integration-definitions';
import { isUsageReportingEnabled, USAGE_REPORTING, USAGE_REPORTING_SWITCH } from '../usage/usage-reporting.config';
import { reportDay, UsageReportingHandler, usageReportingProviders } from '../usage/usage-reporting.handler';

const USAGE = 'POST /v1/instances/me/usage';
const OTHER_LINK = '01JNE7V9J03J6XQ2WN8H0Z8QTH';
const ON = { EVER_CONNECT_ENABLED: 'true', [USAGE_REPORTING_SWITCH]: 'true' };

/**
 * The usage report: the daily count of active employees of a linked organization, only with
 * `EVER_CONNECT_USAGE_REPORTING_ENABLED=true`, while the link has `usage_reporting` enabled on Ever Platform and its
 * entitlement grants the feature. A count only, once a day, and nothing at all with the switch off.
 */
describe('usage reporting', () => {
	describe('the switch', () => {
		it('is off unless EVER_CONNECT_USAGE_REPORTING_ENABLED is exactly true, with the connection loaded', () => {
			const warnings: string[] = [];
			const warn = (message: string) => warnings.push(message);
			expect(isUsageReportingEnabled({}, warn)).toBe(false);
			expect(isUsageReportingEnabled({ [USAGE_REPORTING_SWITCH]: 'true' }, warn)).toBe(false);
			expect(isUsageReportingEnabled({ ...ON, [USAGE_REPORTING_SWITCH]: 'false' }, warn)).toBe(false);
			expect(isUsageReportingEnabled({ ...ON, [USAGE_REPORTING_SWITCH]: '' }, warn)).toBe(false);
			expect(warnings).toEqual([]);
			expect(isUsageReportingEnabled({ ...ON, [USAGE_REPORTING_SWITCH]: 'TRUE' }, warn)).toBe(false);
			expect(warnings).toHaveLength(1);
			expect(warnings[0]).not.toContain('TRUE');
			expect(isUsageReportingEnabled(ON, warn)).toBe(true);
		});

		it('registers the handler only with the switch on', () => {
			expect(usageReportingProviders({})).toEqual([]);
			expect(usageReportingProviders({ EVER_CONNECT_ENABLED: 'true' })).toEqual([]);
			expect(usageReportingProviders({ ...ON, [USAGE_REPORTING_SWITCH]: 'yes' })).toEqual([]);
			expect(usageReportingProviders(ON)).toEqual([UsageReportingHandler]);
		});

		it('names the day five minutes back, in UTC', () => {
			expect(reportDay(Date.parse('2026-11-28T10:00:00.000Z'))).toBe('2026-11-28');
			expect(reportDay(Date.parse('2026-12-01T00:03:00.000Z'))).toBe('2026-11-30');
			expect(reportDay(Date.parse('2026-12-01T00:06:00.000Z'))).toBe('2026-12-01');
		});
	});

	describe('the report', () => {
		let h: LookupHarness;
		let handler: UsageReportingHandler;

		/** Gauzy's `employee` table, with the columns the count reads. */
		async function createEmployeeTable(): Promise<void> {
			await h.dataSource.query(
				'CREATE TABLE IF NOT EXISTS "employee" ("id" varchar(64) PRIMARY KEY, "tenantId" varchar(64) NULL, "organizationId" varchar(64) NULL, "kind" varchar(16) NULL DEFAULT \'human\', "isActive" tinyint NULL, "isArchived" tinyint NULL, "deletedAt" datetime NULL)'
			);
		}

		async function addEmployee(values: Record<string, unknown> = {}): Promise<void> {
			await insert(h.dataSource, 'better-sqlite3', 'employee', {
				id: randomUUID(),
				tenantId: h.acme.tenantId,
				organizationId: h.acme.organizationId,
				kind: 'human',
				isActive: true,
				isArchived: false,
				...values
			});
		}

		function handlerOn(harness: LookupHarness, registry: IntegrationHandlerRegistry = harness.handlers) {
			return new UsageReportingHandler(
				harness.platformService as never,
				harness.store,
				harness.states,
				{ features: async () => ({ ladder: 'valid', features: { ...harness.features } }) } as never,
				harness.audit,
				harness.signals,
				registry,
				harness.clock
			);
		}

		/** A second organization, linked as `OTHER_LINK`, with usage reporting enabled. */
		async function linkAnotherOrganization(): Promise<void> {
			const other = await seedTenant(
				h.dataSource,
				'better-sqlite3',
				'Other',
				'2026-01-01 00:00:00',
				'ops@other.example'
			);
			const integrationTenantId = await h.store.createLinkRecord(
				{ tenantId: other.tenantId, organizationId: other.organizationId },
				{ link_id: OTHER_LINK, ever_org_id: '01JNE7V9J03J6XQ2WN8H0Z8QTQ', handle: 'other' }
			);
			await h.store.insertLink({
				tenantId: other.tenantId,
				organizationId: other.organizationId,
				integrationTenantId,
				linkId: OTHER_LINK,
				everOrgId: '01JNE7V9J03J6XQ2WN8H0Z8QTQ',
				everHandle: 'other',
				status: 'linked',
				entitlementJwsEncrypted: null,
				entitlementSeq: null,
				entitlementIat: null,
				entitlementExp: null,
				entitlementFetchedAt: null
			});
			await h.store.saveIntegration(
				OTHER_LINK,
				USAGE_REPORTING,
				{ state: 'enabled', enabled: true, consentId: '01JD0000000000000000000CN3' },
				{ tenantId: other.tenantId, organizationId: other.organizationId, integrationTenantId }
			);
		}

		beforeEach(async () => {
			h = await lookupHarness();
			h.features['usage_reporting'] = true;
			await createEmployeeTable();
			handler = handlerOn(h);
			handler.onModuleInit();
			h.platform.on(USAGE, { status: 202, body: {} });
		});

		afterEach(async () => {
			await h.close();
		});

		it('with the handler registered the integration can run here; without it, it reads "coming soon"', async () => {
			const definition = gauzyIntegration(USAGE_REPORTING);
			expect(definition).not.toBeNull();
			expect(h.states.isAvailable(definition as never)).toBe(true);
			const bare = await lookupHarness({ register: false });
			try {
				expect(bare.states.isAvailable(definition as never)).toBe(false);
			} finally {
				await bare.close();
			}
		});

		it('sends nothing before the link has the integration enabled', async () => {
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, false, 'available');
			await h.states.retryPending();
			expect(h.platform.callsTo(USAGE)).toEqual([]);
		});

		it('enabled: sends the count of active employees once a day, with the link and a count only', async () => {
			await addEmployee();
			await addEmployee();
			await addEmployee({ isActive: null });
			// Not counted: an agent, an inactive, an archived and a deleted employee, and one of another organization.
			await addEmployee({ kind: 'agent' });
			await addEmployee({ isActive: false });
			await addEmployee({ isArchived: true });
			await addEmployee({ deletedAt: '2026-11-01 00:00:00' });
			await addEmployee({ organizationId: randomUUID() });
			await h.setIntegration(USAGE_REPORTING, true);
			await h.states.retryPending();

			const calls = h.platform.callsTo(USAGE);
			expect(calls).toHaveLength(1);
			expect(calls[0].body).toEqual({
				items: [{ meter_key: 'employees.reported', quantity: 3, period: '2026-11-07' }]
			});
			expect(calls[0].headers['ever-link-id']).toBe(LINK_ID);
			expect(calls[0].headers['idempotency-key']).toBe(`usage:${LINK_ID}:2026-11-07:3`);
			const audit = (await h.auditRows()).filter((row) => row.action === 'usage.report');
			expect(audit.map((row) => row.details)).toEqual([
				{ link_id: LINK_ID, period: '2026-11-07', count: 3, result: 'accepted' }
			]);

			// The next heartbeat of the same day sends nothing; the next day's sends the count of then.
			await h.states.retryPending();
			expect(h.platform.callsTo(USAGE)).toHaveLength(1);
			await addEmployee();
			h.clock.t += 24 * 3600 * 1000;
			await h.states.retryPending();
			expect(h.platform.callsTo(USAGE)).toHaveLength(2);
			expect(h.platform.callsTo(USAGE)[1].body).toEqual({
				items: [{ meter_key: 'employees.reported', quantity: 4, period: '2026-11-08' }]
			});
		});

		it("when Ever Platform reads it as enabled, today's count is sent at once", async () => {
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, true);
			const row = await h.store.integration(LINK_ID, USAGE_REPORTING);
			await handler.onEnable(row as never);
			expect(h.platform.callsTo(USAGE)).toHaveLength(1);
		});

		it("without the feature in the entitlement, or denied by the operator's policy: nothing is counted or sent", async () => {
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, true);
			h.features['usage_reporting'] = false;
			await h.states.retryPending();
			expect(h.platform.callsTo(USAGE)).toEqual([]);

			h.features['usage_reporting'] = true;
			await h.store.setPolicy(USAGE_REPORTING, false, null);
			await h.states.retryPending();
			expect(h.platform.callsTo(USAGE)).toEqual([]);
		});

		it('denied by EVER_CONNECT_INTEGRATIONS_DENY: nothing is counted or sent', async () => {
			const denied = await lookupHarness({
				env: { ...LOOKUP_ENV, EVER_CONNECT_INTEGRATIONS_DENY: USAGE_REPORTING }
			});
			try {
				denied.features['usage_reporting'] = true;
				handlerOn(denied).onModuleInit();
				denied.platform.on(USAGE, { status: 202, body: {} });
				await denied.setIntegration(USAGE_REPORTING, true);
				await denied.states.retryPending();
				expect(denied.platform.callsTo(USAGE)).toEqual([]);
			} finally {
				await denied.close();
			}
		});

		it('a link that is not live, or a connection that is not connected, sends nothing', async () => {
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, true);
			await h.store.updateLink(LINK_ID, { status: 'suspended' });
			await h.states.retryPending();
			expect(h.platform.callsTo(USAGE)).toEqual([]);

			await h.store.updateLink(LINK_ID, { status: 'linked' });
			await h.store.updateConnection({ status: 'pending_approval' });
			await h.states.retryPending();
			expect(h.platform.callsTo(USAGE)).toEqual([]);
		});

		it('a refused report (422) is not sent again that day; one not taken now is sent at the next heartbeat', async () => {
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, true);

			h.platform.on(USAGE, problem(503, 'unavailable'));
			await h.states.retryPending();
			expect(h.platform.callsTo(USAGE)).toHaveLength(1);
			expect((await h.auditRows()).filter((row) => row.action === 'usage.report')).toEqual([]);

			h.platform.on(USAGE, problem(422, 'validation_failed'));
			await h.states.retryPending();
			expect(h.platform.callsTo(USAGE)).toHaveLength(2);
			await h.states.retryPending();
			expect(h.platform.callsTo(USAGE)).toHaveLength(2);
			const audit = (await h.auditRows()).filter((row) => row.action === 'usage.report');
			expect(audit.map((row) => row.details['result'])).toEqual(['refused']);

			h.platform.on(USAGE, { status: 202, body: {} });
			h.clock.t += 24 * 3600 * 1000;
			await h.states.retryPending();
			expect(h.platform.callsTo(USAGE)).toHaveLength(3);
		});

		it('switched off: the next heartbeat sends nothing, and the day of the last report is forgotten', async () => {
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, true);
			await h.states.retryPending();
			expect(h.platform.callsTo(USAGE)).toHaveLength(1);
			expect(handler.lastReported(LINK_ID)).toBe('2026-11-07');

			await h.setIntegration(USAGE_REPORTING, false);
			await handler.onDisable((await h.store.integration(LINK_ID, USAGE_REPORTING)) as never);
			expect(handler.lastReported(LINK_ID)).toBeNull();
			h.clock.t += 24 * 3600 * 1000;
			await h.states.retryPending();
			expect(h.platform.callsTo(USAGE)).toHaveLength(1);
		});

		it('switched off here while the report is on its way: it is not sent', async () => {
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, true);
			const count = h.store.activeEmployees.bind(h.store);
			jest.spyOn(h.store, 'activeEmployees').mockImplementationOnce(async (tenantId, organizationId) => {
				// The administrator disables it while the employees are counted: off here first, then the handler.
				await h.setIntegration(USAGE_REPORTING, false);
				await handler.onDisable((await h.store.integration(LINK_ID, USAGE_REPORTING)) as never);
				return count(tenantId, organizationId);
			});
			await handler.retry();
			expect(h.platform.callsTo(USAGE)).toEqual([]);
		});

		it('switched off in another process while the report is on its way: it is not sent', async () => {
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, true);
			const count = h.store.activeEmployees.bind(h.store);
			jest.spyOn(h.store, 'activeEmployees').mockImplementationOnce(async (tenantId, organizationId) => {
				// Only the database says so: this process's handler was not told.
				await h.setIntegration(USAGE_REPORTING, false);
				return count(tenantId, organizationId);
			});
			await handler.retry();
			expect(h.platform.callsTo(USAGE)).toEqual([]);
			// Denied by the operator's policy meanwhile: the same.
			await h.setIntegration(USAGE_REPORTING, true);
			jest.spyOn(h.store, 'activeEmployees').mockImplementationOnce(async (tenantId, organizationId) => {
				await h.store.setPolicy(USAGE_REPORTING, false, null);
				return count(tenantId, organizationId);
			});
			await handler.retry();
			expect(h.platform.callsTo(USAGE)).toEqual([]);
		});

		it('two reports of one link at once send one request', async () => {
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, true);
			await Promise.all([handler.retry(), handler.retry()]);
			expect(h.platform.callsTo(USAGE)).toHaveLength(1);
		});

		it('429: the pass stops there, and the next heartbeat reports the links left first', async () => {
			await linkAnotherOrganization();
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, true);

			// The second report of the pass answers 429: the pass stops; the link left is not reported that day.
			let answered = 0;
			h.platform.on(USAGE, () => (answered++ === 1 ? problem(429, 'rate_limited') : { status: 202, body: {} }));
			await h.states.retryPending();
			const day1 = h.platform.callsTo(USAGE).map((call) => call.headers['ever-link-id']);
			expect(day1).toHaveLength(2);
			expect(new Set(day1)).toEqual(new Set([LINK_ID, OTHER_LINK]));

			// The next day, the link left out goes first; then the other.
			h.clock.t += 24 * 3600 * 1000;
			await h.states.retryPending();
			const day2 = h.platform
				.callsTo(USAGE)
				.map((call) => call.headers['ever-link-id'])
				.slice(2);
			expect(day2).toEqual([day1[1], day1[0]]);
		});

		it('429 again from the same link: the links it held back are tried first the next day', async () => {
			await linkAnotherOrganization();
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, true);
			let blocked: string | undefined;
			h.platform.on(USAGE, (call) => {
				blocked ??= call.headers['ever-link-id'];
				return call.headers['ever-link-id'] === blocked
					? problem(429, 'rate_limited')
					: { status: 202, body: {} };
			});
			await h.states.retryPending();
			expect(h.platform.callsTo(USAGE)).toHaveLength(1);

			h.clock.t += 24 * 3600 * 1000;
			await h.states.retryPending();
			const day2 = h.platform
				.callsTo(USAGE)
				.slice(1)
				.map((call) => call.headers['ever-link-id']);
			// The one held back goes first and is taken; then the one that answered 429 is tried again.
			expect(day2).toHaveLength(2);
			expect(day2[0]).not.toBe(blocked);
			expect(day2[1]).toBe(blocked);
		});

		it('switched off while the request is in flight: the day is not kept, so a switch-on today reports again', async () => {
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, true);
			h.platform.on(USAGE, async () => {
				await h.setIntegration(USAGE_REPORTING, false);
				await handler.onDisable((await h.store.integration(LINK_ID, USAGE_REPORTING)) as never);
				return { status: 202, body: {} };
			});
			await handler.retry();
			expect(h.platform.callsTo(USAGE)).toHaveLength(1);
			expect(handler.lastReported(LINK_ID)).toBeNull();

			h.platform.on(USAGE, { status: 202, body: {} });
			await h.setIntegration(USAGE_REPORTING, true);
			await handler.retry();
			expect(h.platform.callsTo(USAGE)).toHaveLength(2);
			expect(handler.lastReported(LINK_ID)).toBe('2026-11-07');
		});

		it('credentials revoked: the installation is told once, and the pass stops', async () => {
			await linkAnotherOrganization();
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, true);
			let revoked = 0;
			const subscription = h.signals.revoked$.subscribe(() => revoked++);
			h.platform.on(USAGE, problem(401, 'credential_revoked'));
			await h.states.retryPending();
			subscription.unsubscribe();
			expect(h.platform.callsTo(USAGE)).toHaveLength(1);
			expect(revoked).toBe(1);
		});

		it('an audit write that fails after a report was taken: the pass goes on, the report is not sent again, and the entry is saved at the next heartbeat', async () => {
			await linkAnotherOrganization();
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, true);
			const reportedAt = h.clock.t;
			const write = jest.spyOn(h.audit, 'record').mockRejectedValueOnce(new Error('database unavailable'));
			try {
				await h.states.retryPending();
				// Both links were reported; the first audit write failed, the second was saved.
				expect(h.platform.callsTo(USAGE)).toHaveLength(2);
				expect((await h.auditRows()).filter((row) => row.action === 'usage.report')).toHaveLength(1);
				const failed = write.mock.calls[0][0];

				h.clock.t += 60_000;
				await h.states.retryPending();
				expect(h.platform.callsTo(USAGE)).toHaveLength(2);
				expect(write).toHaveBeenCalledTimes(3);
				expect(write.mock.calls[2][0]).toEqual({ ...failed, at: reportedAt });
				const audit = (await h.auditRows()).filter((row) => row.action === 'usage.report');
				expect(audit.map((row) => row.details['link_id']).sort()).toEqual([LINK_ID, OTHER_LINK].sort());

				// Saved once: the next heartbeat writes nothing more.
				h.clock.t += 60_000;
				await h.states.retryPending();
				expect(write).toHaveBeenCalledTimes(3);
			} finally {
				write.mockRestore();
			}
		});

		it('an audit entry whose link is gone (organization deleted, history purged) is dropped, not saved', async () => {
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, true);
			const write = jest.spyOn(h.audit, 'record').mockRejectedValueOnce(new Error('database unavailable'));
			try {
				await handler.retry();
				expect(h.platform.callsTo(USAGE)).toHaveLength(1);
				expect(write).toHaveBeenCalledTimes(1);

				await h.store.deleteLink(LINK_ID);
				h.clock.t += 60_000;
				await handler.retry();
				await handler.retry();
				expect(write).toHaveBeenCalledTimes(1);
				expect((await h.auditRows()).filter((row) => row.action === 'usage.report')).toEqual([]);
			} finally {
				write.mockRestore();
			}
		});

		it('two reports of one day with the same count (switched off and on) keep both queued audit entries', async () => {
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, true);
			const write = jest
				.spyOn(h.audit, 'record')
				.mockRejectedValueOnce(new Error('database unavailable'))
				.mockRejectedValueOnce(new Error('database unavailable'));
			try {
				await handler.retry();
				await h.setIntegration(USAGE_REPORTING, false);
				await handler.onDisable((await h.store.integration(LINK_ID, USAGE_REPORTING)) as never);
				await h.setIntegration(USAGE_REPORTING, true);
				// Switched on again: today's count is sent at once, while the first entry is still queued.
				await handler.onEnable((await h.store.integration(LINK_ID, USAGE_REPORTING)) as never);
				expect(h.platform.callsTo(USAGE)).toHaveLength(2);
				expect(write).toHaveBeenCalledTimes(2);

				h.clock.t += 60_000;
				await handler.retry();
				expect(write).toHaveBeenCalledTimes(4);
				expect((await h.auditRows()).filter((row) => row.action === 'usage.report')).toHaveLength(2);
			} finally {
				write.mockRestore();
			}
		});

		it('overlapping heartbeats save a queued audit entry once', async () => {
			await addEmployee();
			await h.setIntegration(USAGE_REPORTING, true);
			const write = jest.spyOn(h.audit, 'record').mockRejectedValueOnce(new Error('database unavailable'));
			try {
				await handler.retry();
				expect(write).toHaveBeenCalledTimes(1);

				h.clock.t += 60_000;
				await Promise.all([handler.retry(), handler.retry()]);
				expect(h.platform.callsTo(USAGE)).toHaveLength(1);
				expect(write).toHaveBeenCalledTimes(2);
				expect((await h.auditRows()).filter((row) => row.action === 'usage.report')).toHaveLength(1);
			} finally {
				write.mockRestore();
			}
		});
	});
});
