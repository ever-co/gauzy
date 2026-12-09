import { FileStorageProviderEnum } from './file-provider';
import {
	ApiClientKind,
	AUTOMATION_WEBHOOKS,
	CONNECTED_ACCOUNTS,
	ConnectedAccountOwnerType,
	ConnectedAccountStatus,
	ConnectorSignInKind,
	HUB_WEBHOOK_SOURCES,
	HealthSubjectType,
	IApiLimits,
	IAutomationWebhooks,
	IConnectedAccount,
	IConnectedAccounts,
	IConnectedAccountSummary,
	IConnectorManifest,
	IHubWebhookSource,
	IInboundDelivery,
	IInboundEndpoint,
	IInboundHandler,
	IInboundHandlerDeclaration,
	IIntegrationEventTypeDeclaration,
	IIntegrationHealth,
	IIntegrationHttpClient,
	IIntegrationHubEventPayloads,
	IIntegrationLogSource,
	IRecordChangeEventData,
	IStorageTargets,
	InboundDeliveryStatus,
	InboundDeliveryVerdict,
	InboundSignatureScheme,
	INTEGRATION_HEALTH,
	INTEGRATION_HTTP,
	INTEGRATION_HUB_EVENT_NAMES,
	INTEGRATION_HUB_LIMITS,
	INTEGRATION_HUB_SETTING_KEYS,
	INTEGRATION_LOG_SOURCES,
	IntegrationCallDirection,
	IntegrationCallKind,
	IntegrationHealthCause,
	IntegrationHubEventName,
	OAuthAppAudience,
	STORAGE_TARGETS,
	StorageTargetPurpose,
	StorageWriteStatus,
	WebhookSignatureMismatch
} from './integration-hub.model';
import { IIntegration, IntegrationSource } from './integration.model';
import { SyncDirection } from './integration-sync.model';
import {
	IWebhookDelivery,
	IWebhookSubscription,
	WebhookDeliveryStatus,
	WebhookDisabledReason,
	WebhookPayloadMode
} from './webhook.model';

const TENANT_ID = '3a6c9e20-0000-4000-8000-000000000001';
const ACME_EU = '3a6c9e20-0000-4000-8000-000000000002';
const MARIE = '3a6c9e20-0000-4000-8000-000000000003';
const SCOPE = { tenantId: TENANT_ID, organizationId: ACME_EU };

/** One payload per event: a name without a payload, or a payload of the wrong shape, does not compile. */
const SAMPLE_EVENTS: { [Name in IntegrationHubEventName]: IIntegrationHubEventPayloads[Name] } = {
	'integration_hub.subscription.paused': { subscriptionId: 'sub-1', ownerUserId: MARIE },
	'integration_hub.subscription.disabled': { subscriptionId: 'sub-1' },
	'integration_hub.delivery.dead': { subscriptionId: 'sub-1', deliveryId: 'delivery-1' },
	'integration_hub.connected_account.expiring': {
		connectedAccountId: 'account-1',
		connectedAppId: 'app-1',
		ownerType: ConnectedAccountOwnerType.USER,
		ownerUserId: MARIE,
		expiresAt: '2026-12-13T09:00:00.000Z'
	},
	'integration_hub.connected_account.expired': {
		connectedAccountId: 'account-1',
		connectedAppId: 'app-1',
		ownerType: ConnectedAccountOwnerType.USER
	},
	'integration_hub.connected_account.revoked': {
		connectedAccountId: 'account-2',
		connectedAppId: 'app-1',
		ownerType: ConnectedAccountOwnerType.ORGANIZATION
	},
	'integration_hub.storage_write.failed': { targetId: 'target-1', writeId: 'write-1', purpose: 'BACKUPS' }
};

/** The stored columns of the plan and the enums whose values they hold. */
const STORED_ENUMS: Array<{ column: string; width: number; values: string[] }> = [
	{
		column: 'integration_inbound_endpoint.signatureScheme',
		width: 16,
		values: Object.values(InboundSignatureScheme)
	},
	{ column: 'integration_inbound_delivery.verdict', width: 16, values: Object.values(InboundDeliveryVerdict) },
	{ column: 'integration_inbound_delivery.status', width: 12, values: Object.values(InboundDeliveryStatus) },
	{ column: 'integration_call_log.direction', width: 4, values: Object.values(IntegrationCallDirection) },
	{ column: 'integration_call_log.kind', width: 16, values: Object.values(IntegrationCallKind) },
	{ column: 'integration_oauth_app.audience', width: 12, values: Object.values(OAuthAppAudience) },
	{ column: 'integration_connected_account.ownerType', width: 12, values: Object.values(ConnectedAccountOwnerType) },
	{ column: 'integration_connected_account.status', width: 10, values: Object.values(ConnectedAccountStatus) },
	{ column: 'integration_storage_target.providerKind', width: 16, values: Object.values(FileStorageProviderEnum) },
	{ column: 'integration_storage_write.status', width: 8, values: Object.values(StorageWriteStatus) },
	{ column: 'integration_api_usage.clientKind', width: 16, values: Object.values(ApiClientKind) },
	{ column: 'integration_health_snapshot.subjectType', width: 16, values: Object.values(HealthSubjectType) },
	{ column: 'webhook_subscription.disabledReason', width: 32, values: Object.values(WebhookDisabledReason) },
	{ column: 'webhook_subscription.payloadMode', width: 8, values: Object.values(WebhookPayloadMode) },
	{ column: 'integration.source', width: 12, values: Object.values(IntegrationSource) }
];

describe('integration hub contracts', () => {
	it('fits every stored enum value in the width of its column', () => {
		const tooWide = STORED_ENUMS.flatMap(({ column, width, values }) =>
			values.filter((value) => value.length > width).map((value) => `${column}: ${value}`)
		);

		expect(tooWide).toEqual([]);
	});

	it('gives every hub event one payload of ids, named integration_hub.*', () => {
		const names = Object.values(INTEGRATION_HUB_EVENT_NAMES);

		expect(Object.keys(SAMPLE_EVENTS).sort()).toEqual([...names].sort());
		for (const name of names) {
			expect(name).toMatch(/^integration_hub\.[a-z_]+\.[a-z_]+$/);
		}
	});

	it('keeps the limits the specification states', () => {
		expect(INTEGRATION_HUB_LIMITS).toEqual({
			inboundMaxBodyBytes: 1048576,
			callLogPartMaxBytes: 16384,
			deliveryAnswerExcerptBytes: 4096,
			rotationOverlapHours: 24,
			signInStateMinutes: 10,
			deadLetterDays: 7,
			logRetentionDays: { minimum: 7, maximum: 365, default: 30 },
			deliveryRetentionDays: { minimum: 7, maximum: 180, suggested: 30 }
		});
	});

	it('names every setting under integration-hub', () => {
		for (const key of Object.values(INTEGRATION_HUB_SETTING_KEYS)) {
			expect(key).toMatch(/^integration-hub\.[a-zA-Z]+$/);
		}
		expect(INTEGRATION_HUB_SETTING_KEYS.PAUSE_FAILING_SYNCS).toBe('integration-hub.pauseFailingSyncs');
	});

	it('names each port token by its own name', () => {
		const tokens = [
			CONNECTED_ACCOUNTS,
			STORAGE_TARGETS,
			INTEGRATION_HTTP,
			INTEGRATION_HEALTH,
			AUTOMATION_WEBHOOKS,
			INTEGRATION_LOG_SOURCES,
			HUB_WEBHOOK_SOURCES
		];

		expect(tokens).toEqual([
			'CONNECTED_ACCOUNTS',
			'STORAGE_TARGETS',
			'INTEGRATION_HTTP',
			'INTEGRATION_HEALTH',
			'AUTOMATION_WEBHOOKS',
			'INTEGRATION_LOG_SOURCES',
			'HUB_WEBHOOK_SOURCES'
		]);
	});

	it('keeps an existing subscription, delivery and integration valid without any of the new fields', () => {
		const subscription: IWebhookSubscription = {
			...SCOPE,
			name: 'Acme orders',
			url: 'https://hooks.example.com/orders',
			secret: 'signing-secret-example',
			events: ['order.placed'],
			failureCount: 0
		};
		const delivery: IWebhookDelivery = {
			...SCOPE,
			subscriptionId: 'sub-1',
			eventId: 'event-1',
			eventName: 'order.placed',
			payload: { id: 'order-1' },
			status: WebhookDeliveryStatus.DELIVERED,
			attemptCount: 1
		};
		const integration: IIntegration = { name: 'Acme tracker', imgSrc: 'acme.svg' };

		expect(subscription.ownerScoped).toBeUndefined();
		expect(subscription.disabledReason).toBeUndefined();
		expect(delivery.isTest).toBeUndefined();
		expect(integration.source).toBeUndefined();
	});

	it('types a paused subscription, a replayed delivery and a connector row', () => {
		const paused: IWebhookSubscription = {
			...SCOPE,
			name: 'Acme invoices',
			url: 'https://hooks.example.com/invoices',
			secret: 'signing-secret-example',
			events: ['invoice.paid', 'employee.created'],
			failureCount: 0,
			disabledAt: new Date('2026-11-29T10:00:00.000Z'),
			disabledReason: WebhookDisabledReason.OWNER_PAUSED,
			disabledByUserId: MARIE,
			ownerUserId: MARIE,
			ownerScoped: true,
			maxPerMinute: 60,
			payloadMode: WebhookPayloadMode.IDS
		};
		const replay: IWebhookDelivery = {
			...SCOPE,
			subscriptionId: 'sub-1',
			eventId: 'event-1',
			eventName: 'invoice.paid',
			payload: { id: 'invoice-1' },
			status: WebhookDeliveryStatus.PENDING,
			attemptCount: 0,
			replayOfDeliveryId: 'delivery-1',
			replayedByUserId: MARIE,
			payloadVersion: '1'
		};
		const connector: IIntegration = {
			name: 'Acme contacts',
			imgSrc: 'acme-contacts.svg',
			provider: 'acme-contacts',
			source: IntegrationSource.PLUGIN,
			capabilities: {
				entities: [{ entity: 'contact', direction: SyncDirection.BOTH }],
				signIn: ConnectorSignInKind.OAUTH2
			}
		};

		expect(paused.disabledReason).toBe('OWNER_PAUSED');
		expect(replay.replayOfDeliveryId).toBe('delivery-1');
		expect(connector.capabilities.entities[0].direction).toBe('BOTH');
	});

	it('types what plugins declare: event types, inbound handlers and connector manifests', async () => {
		const eventType: IIntegrationEventTypeDeclaration = {
			key: 'invoice.paid',
			description: 'An invoice was paid in full.',
			schema: { type: 'object', required: ['invoiceId'] },
			sample: { invoiceId: 'invoice-1' },
			permission: 'INVOICES_VIEW'
		};
		const declaration: IInboundHandlerDeclaration = {
			key: 'acme.order-intake',
			label: 'Order intake',
			permission: 'ORDERS_EDIT',
			refSchema: { type: 'object' }
		};
		const handler: IInboundHandler = {
			key: declaration.key,
			handle: async (input) => ({ processed: input.body.length > 0, recordType: 'order', recordId: 'order-9' })
		};
		const manifest: IConnectorManifest = {
			key: 'acme-contacts',
			name: 'Acme contacts',
			version: '1.0.0',
			featureKey: 'FEATURE_CONTACT',
			categories: ['CRM'],
			signIn: { kind: ConnectorSignInKind.OAUTH2, appKey: 'acme-contacts', scopes: ['contacts.read'] },
			entities: [{ entity: 'contact', direction: SyncDirection.BOTH }],
			events: { in: ['contact.changed'], out: ['organization_contact.updated'] },
			rateHints: { requestsPerMinute: 120, retryAfterHeader: 'Retry-After' }
		};

		const result = await handler.handle({
			...SCOPE,
			endpointId: 'endpoint-1',
			deliveryId: 'delivery-1',
			headers: { 'content-type': 'application/json' },
			body: '{"order":"A-1"}',
			receivedAt: new Date('2026-11-29T10:00:00.000Z'),
			isTest: false
		});

		expect(eventType.key).toBe('invoice.paid');
		expect(result).toEqual({ processed: true, recordType: 'order', recordId: 'order-9' });
		expect(manifest.entities[0].direction).toBe('BOTH');
	});

	it('types an inbound endpoint and a refused delivery', () => {
		const endpoint: IInboundEndpoint = {
			...SCOPE,
			name: 'Acme shop orders',
			tokenHash: 'a'.repeat(64),
			handlerKey: 'acme.order-intake',
			signatureScheme: InboundSignatureScheme.HMAC_SHA256,
			allowedSources: ['203.0.113.0/24'],
			maxBodyBytes: INTEGRATION_HUB_LIMITS.inboundMaxBodyBytes,
			deliveryKeyHeader: 'X-Delivery-Id',
			isTestMode: false,
			receivedCount: 2
		};
		const duplicate: IInboundDelivery = {
			...SCOPE,
			endpointId: 'endpoint-1',
			deliveryKey: 'order-A-1',
			receivedAt: new Date('2026-11-29T10:00:01.000Z'),
			sizeBytes: 15,
			verdict: InboundDeliveryVerdict.DUPLICATE,
			status: InboundDeliveryStatus.REFUSED,
			attemptCount: 0
		};

		expect(endpoint.maxBodyBytes).toBe(1048576);
		expect(duplicate.status).toBe('REFUSED');
	});

	it('hands a consumer a connected account without its tokens', async () => {
		const stored: IConnectedAccount = {
			...SCOPE,
			id: 'account-1',
			connectedAppId: 'app-1',
			ownerType: ConnectedAccountOwnerType.USER,
			ownerUserId: MARIE,
			externalAccountId: 'marie@example.com',
			scopesGranted: ['mail.read'],
			accessToken: 'access-example',
			refreshToken: 'refresh-example',
			status: ConnectedAccountStatus.ACTIVE,
			consents: ['FEATURE_COMMUNICATIONS']
		};
		const { accessToken, refreshToken, ...summary } = stored;
		const accounts: IConnectedAccounts = {
			list: async (): Promise<IConnectedAccountSummary[]> => [summary],
			authorizeUrl: async (appKey, consents, returnPath) =>
				`https://id.example.com/authorize?app=${appKey}&consents=${consents.join(',')}&return=${returnPath}`,
			accessToken: async () => ({ accessToken, expiresAt: null })
		};

		const listed = await accounts.list(
			{ ...SCOPE, ownerType: ConnectedAccountOwnerType.USER, userId: MARIE },
			'mail'
		);

		expect(listed).toEqual([summary]);
		expect(Object.keys(listed[0])).not.toContain('accessToken');
		expect(Object.keys(listed[0])).not.toContain('refreshToken');
		expect(refreshToken).toBe('refresh-example');
		expect(await accounts.accessToken('account-1', 'FEATURE_COMMUNICATIONS')).toEqual({
			accessToken: 'access-example',
			expiresAt: null
		});
	});

	it('types the ports other features call', async () => {
		const storage: IStorageTargets = {
			resolve: async (purpose) => ({ providerKind: FileStorageProviderEnum.LOCAL, purpose }),
			write: async (_purpose, content, meta) => {
				const sizeBytes = content instanceof Uint8Array ? content.length : 0;
				return { objectKey: `exports/${meta.fileName}`, sizeBytes };
			}
		};
		const http: IIntegrationHttpClient = {
			request: async (request) => ({ statusCode: 200, headers: {}, body: request.url, durationMs: 12 })
		};
		const health: IIntegrationHealth = { report: async () => undefined };
		const webhooks: IAutomationWebhooks = {
			call: async () => ({ delivered: true, responseStatus: 204, durationMs: 40 })
		};
		const log: IIntegrationLogSource = {
			key: 'webhook_delivery',
			list: async () => ({ items: [] }),
			find: async () => null
		};
		const zapierLike: IHubWebhookSource = {
			key: 'automation-platform',
			subscriptions: async () => [],
			deliveries: async () => []
		};
		const limits: IApiLimits = {
			allClients: { perDay: 100000 },
			perKind: { [ApiClientKind.AGENT]: { perMinute: 60 } }
		};

		expect(await storage.resolve(StorageTargetPurpose.EXPORTS, SCOPE)).toEqual({
			providerKind: 'LOCAL',
			purpose: 'EXPORTS'
		});
		expect(
			await storage.write('commerce.feed', new Uint8Array([1, 2, 3]), { ...SCOPE, fileName: 'feed.csv' })
		).toEqual({ objectKey: 'exports/feed.csv', sizeBytes: 3 });
		expect((await http.request({ ...SCOPE, method: 'GET', url: 'https://api.example.com/ping' })).body).toBe(
			'https://api.example.com/ping'
		);
		await health.report(
			{ ...SCOPE, subjectType: HealthSubjectType.ACCOUNT, subjectId: 'account-1' },
			'2026-11-29',
			{
				successRate: 0.98,
				failures: 2
			}
		);
		expect(
			(await webhooks.call({ ...SCOPE, url: 'https://hooks.example.com/flow', body: { dealId: 'deal-1' } }))
				.delivered
		).toBe(true);
		expect(await log.list({ tenantId: TENANT_ID }, { direction: IntegrationCallDirection.OUT })).toEqual({
			items: []
		});
		expect(await zapierLike.subscriptions({ tenantId: TENANT_ID })).toEqual([]);
		expect(limits.perKind.AGENT.perMinute).toBe(60);
		expect(Object.values(IntegrationHealthCause)).toContain('SIGN_IN_EXPIRING');
		expect(Object.values(WebhookSignatureMismatch)).toEqual(['MALFORMED', 'SECRET', 'TIME_WINDOW', 'BODY']);
	});

	it('types the payload the core record-change events carry', () => {
		const employeeUpdated: IRecordChangeEventData = {
			recordType: 'employee',
			recordId: 'employee-1',
			userId: 'user-1',
			contactId: null,
			organizationPositionId: null,
			changedFields: ['isActive']
		};

		expect(employeeUpdated.changedFields).toEqual(['isActive']);
		expect(employeeUpdated.contactId).toBeNull();
	});
});
