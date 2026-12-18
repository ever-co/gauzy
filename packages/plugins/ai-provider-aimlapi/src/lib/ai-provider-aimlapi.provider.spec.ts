import type { IAiChatModelList, IAiProviderCredentials } from '@gauzy/plugin-ai-chat';

// `createModel` loads the AI SDK through `importEsm`; stubbing only that loader lets a spec inspect the
// options handed to the SDK factory while every other helper (the SSRF guard included) stays real.
// One shared stub: every case re-requires the provider after `jest.resetModules()`.
const mockImportEsm = jest.fn();
jest.mock('@gauzy/plugin-ai-chat', () => ({
	...jest.requireActual('@gauzy/plugin-ai-chat'),
	importEsm: (...args: unknown[]) => mockImportEsm(...args)
}));

// The SSRF egress guard resolves the provider host before the mocked `fetch` answers. Answer that
// lookup with a fixed public address, so no case waits on — or depends on — real DNS.
jest.mock('dns', () => ({
	...jest.requireActual('dns'),
	lookup: (_hostname: string, _options: unknown, callback: (error: null, addresses: unknown) => void) =>
		callback(null, [{ address: '93.184.215.14', family: 4 }])
}));

// The guard's transport opens real sockets and connects through its own address check. Hand its
// requests to the `global.fetch` stub each case installs instead: only the socket layer is replaced,
// while the URL check and the DNS pre-flight stay real.
jest.mock('../../../ai-chat/src/lib/ssrf/fetch-over-node-http', () => ({
	fetchOverNodeHttp: (input: string | URL | Request, init?: RequestInit) => global.fetch(input, init)
}));

interface AimlapiModel {
	id: string;
	type?: string;
	info?: { name?: string };
	capabilities?: string[];
}

const model = (overrides: Partial<AimlapiModel> & { id: string }): AimlapiModel => ({
	type: 'openai/chat-completions',
	capabilities: ['streaming', 'tools', 'vision'],
	...overrides
});

const jsonResponse = (body: unknown): Response =>
	new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

/** Fresh module each time: the catalogue cache is module-level and keyed 'public' for everyone. */
const loadDefinition = () => {
	jest.resetModules();
	return require('./ai-provider-aimlapi.provider').aimlapiProviderDefinition;
};

const realFetch = global.fetch;
afterEach(() => {
	global.fetch = realFetch;
	mockImportEsm.mockReset();
});

/**
 * The AI/ML API catalogue lists every model under every endpoint it serves (chat completions,
 * Anthropic messages, Responses, images, video, speech, embeddings, realtime). Only chat-completions
 * models that can call tools and stream are usable by the agent.
 */
describe('aimlapiProviderDefinition.listModels', () => {
	const load = async (
		models: AimlapiModel[],
		credentials: IAiProviderCredentials | null = null
	): Promise<{ result: IAiChatModelList; fetchMock: jest.Mock }> => {
		const definition = loadDefinition();
		const fetchMock = jest.fn().mockResolvedValue(jsonResponse({ data: models }));
		global.fetch = fetchMock as unknown as typeof fetch;
		return { result: await definition.listModels(credentials), fetchMock };
	};

	it('keeps a tool-capable, streaming chat-completions model, labelled by its catalogue name', async () => {
		const { result } = await load([model({ id: 'anthropic/claude-sonnet-5', info: { name: 'Claude Sonnet 5' } })]);

		expect(result).toEqual({
			models: [{ id: 'anthropic/claude-sonnet-5', label: 'Claude Sonnet 5', providerId: 'aimlapi' }],
			source: 'live',
			stale: false
		});
	});

	it.each([
		['Anthropic messages', 'anthropic/messages'],
		['Responses', 'openai/responses/submit'],
		['image', 'openai/image-generations'],
		['video', 'internal/video-generations/submit'],
		['speech', 'internal/text-to-speech'],
		['embedding', 'openai/embeddings'],
		['realtime', 'realtime/openai-realtime']
	])('drops a %s model', async (_label, type) => {
		const { result } = await load([model({ id: 'vendor/thing', type })]);

		expect(result.source).toBe('curated');
	});

	it('drops a chat model that cannot call tools', async () => {
		const { result } = await load([model({ id: 'vendor/no-tools', capabilities: ['streaming'] })]);

		expect(result.source).toBe('curated');
	});

	it('drops a chat model that cannot stream', async () => {
		const { result } = await load([model({ id: 'vendor/no-stream', capabilities: ['tools'] })]);

		expect(result.source).toBe('curated');
	});

	it('reads the public catalogue from api.aimlapi.com and never sends the API key there', async () => {
		const { fetchMock } = await load([model({ id: 'openai/gpt-5-5' })], {
			apiKey: 'sk-test-not-a-real-key',
			source: 'tenant'
		});

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] as [string | URL, RequestInit | undefined];
		expect(new URL(String(url)).host).toBe('api.aimlapi.com');
		expect(String(url)).toBe('https://api.aimlapi.com/v1/models?include=all');
		expect(JSON.stringify(init?.headers ?? {})).not.toContain('sk-test-not-a-real-key');
		expect(new Headers(init?.headers).get('authorization')).toBeNull();
	});

	it('falls back to the curated list when the fetch fails', async () => {
		const definition = loadDefinition();
		global.fetch = jest.fn().mockRejectedValue(new Error('network')) as unknown as typeof fetch;

		const result: IAiChatModelList = await definition.listModels(null);

		expect(result.source).toBe('curated');
		expect(result.models.map((entry) => entry.id)).toContain(definition.defaultModel);
	});
});

describe('aimlapiProviderDefinition.createModel', () => {
	const sdkFactory = () => {
		const chatModel = jest.fn().mockReturnValue({});
		const factory = jest.fn().mockReturnValue({ chatModel });
		mockImportEsm.mockResolvedValue({ createOpenAICompatible: factory });
		return { factory, chatModel };
	};

	it('sends the key to the OpenAI-compatible API on api.aimlapi.com by default', async () => {
		const definition = loadDefinition();
		const { factory, chatModel } = sdkFactory();

		await definition.createModel('anthropic/claude-sonnet-5', {
			apiKey: 'sk-test-not-a-real-key',
			source: 'environment'
		});

		expect(mockImportEsm).toHaveBeenCalledWith('@ai-sdk/openai-compatible');
		const options = factory.mock.calls[0][0];
		expect(options.name).toBe('aimlapi');
		expect(options.baseURL).toBe('https://api.aimlapi.com/v1');
		expect(new URL(options.baseURL).host).toBe('api.aimlapi.com');
		expect(options.apiKey).toBe('sk-test-not-a-real-key');
		// An operator-configured key stays on the SDK's default transport.
		expect(options.fetch).toBeUndefined();
		expect(chatModel).toHaveBeenCalledWith('anthropic/claude-sonnet-5');
	});

	it('routes a tenant base URL through the egress guard, which refuses to follow redirects', async () => {
		const definition = loadDefinition();
		const { factory } = sdkFactory();

		await definition.createModel('openai/gpt-5-5', {
			apiKey: 'sk-test-not-a-real-key',
			baseUrl: 'https://proxy.example.com/v1',
			source: 'tenant'
		});

		const { fetch: sdkFetch, baseURL } = factory.mock.calls[0][0] as { fetch?: typeof fetch; baseURL: string };
		expect(baseURL).toBe('https://proxy.example.com/v1');
		expect(typeof sdkFetch).toBe('function');

		const transport = jest.fn().mockResolvedValue(jsonResponse({}));
		global.fetch = transport as unknown as typeof fetch;
		await (sdkFetch as typeof fetch)('https://proxy.example.com/v1/chat/completions', {
			method: 'POST',
			headers: { authorization: 'Bearer sk-test-not-a-real-key' }
		});

		// The key goes to the host the tenant chose and nowhere else: a 3xx to another host errors out.
		expect(transport).toHaveBeenCalledTimes(1);
		expect(transport.mock.calls[0][1].redirect).toBe('error');
	});

	it('refuses a tenant base URL that points at an internal address', async () => {
		const definition = loadDefinition();
		const { factory } = sdkFactory();

		await definition.createModel('openai/gpt-5-5', {
			apiKey: 'sk-test-not-a-real-key',
			baseUrl: 'http://169.254.169.254/v1',
			source: 'tenant'
		});

		const { fetch: sdkFetch } = factory.mock.calls[0][0] as { fetch?: typeof fetch };
		const transport = jest.fn();
		global.fetch = transport as unknown as typeof fetch;
		await expect(
			(sdkFetch as typeof fetch)('http://169.254.169.254/v1/chat/completions', { method: 'POST' })
		).rejects.toThrow(/not allowed/);
		expect(transport).not.toHaveBeenCalled();
	});
});

describe('aimlapiProviderDefinition', () => {
	it('registers as a named provider with its own key and base URL variables', () => {
		const definition = loadDefinition();

		expect(definition.id).toBe('aimlapi');
		expect(definition.label).toBe('AI/ML API');
		expect(definition.apiKeyEnvVars).toEqual(['AIMLAPI_API_KEY']);
		expect(definition.baseUrlEnvVar).toBe('AIMLAPI_BASE_URL');
		expect(definition.defaultBaseUrl).toBe('https://api.aimlapi.com/v1');
		expect(definition.models.map((entry: { id: string }) => entry.id)).toContain(definition.defaultModel);
	});
});
