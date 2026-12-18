import { AiProviderEnum, IAiChatModel } from '@gauzy/contracts';
import {
	IAiChatModelList,
	IAiChatProviderDefinition,
	IAiProviderCredentials,
	createAiProviderSdkFetch,
	createCatalogueCache,
	fetchCatalogueJson,
	importEsm,
	publicCatalogue
} from '@gauzy/plugin-ai-chat';

/** Stable provider id used by the registry, the UI and BYOK credentials. */
const PROVIDER_ID = AiProviderEnum.AIMLAPI;

/** AI/ML API's OpenAI-compatible API base. */
const DEFAULT_BASE_URL = 'https://api.aimlapi.com/v1';

/**
 * Public model catalogue. `include=all` lists every model with its endpoint `type` and capabilities;
 * no credential is needed, so the key is never sent here.
 */
const CATALOGUE_URL = 'https://api.aimlapi.com/v1/models?include=all';

/** Endpoint type of the models served by `/chat/completions` — the only one the chat engine uses. */
const CHAT_COMPLETIONS_TYPE = 'openai/chat-completions';

/**
 * Popular chat models routed through AI/ML API (shown in the model selector). All are served by
 * `/chat/completions` with tool calling and streaming; any other chat model id from the catalogue
 * can still be requested.
 */
const MODELS: IAiChatModel[] = [
	{ id: 'anthropic/claude-sonnet-5', label: 'Claude Sonnet 5', providerId: PROVIDER_ID },
	{ id: 'openai/gpt-5-5', label: 'GPT-5.5', providerId: PROVIDER_ID },
	{ id: 'google/gemini-3.5-flash', label: 'Gemini 3.5 Flash', providerId: PROVIDER_ID },
	{ id: 'deepseek/deepseek-v4-flash', label: 'DeepSeek V4 Flash', providerId: PROVIDER_ID }
];

/** Model catalogue cache. The catalogue is public, so one entry serves every tenant. */
const catalogueCache = createCatalogueCache<IAiChatModel[]>();

/**
 * Every AI/ML API model the agent can actually drive.
 *
 * The catalogue also lists image, video, speech, embedding and realtime models, and the same chat
 * model again under its Anthropic- and Responses-shaped endpoints (`type`). Of the chat-completions
 * models, the agent needs tool calling and a streamed reply (`capabilities`).
 */
const listCatalogue = async (): Promise<IAiChatModelList> =>
	publicCatalogue({
		curated: MODELS,
		cache: catalogueCache,
		load: async () => {
			const body = await fetchCatalogueJson<{
				data?: {
					id: string;
					type?: string;
					info?: { name?: string };
					capabilities?: string[];
				}[];
			}>(CATALOGUE_URL);
			return (body.data ?? [])
				.filter(
					(m) =>
						typeof m?.id === 'string' &&
						m.type === CHAT_COMPLETIONS_TYPE &&
						(m.capabilities ?? []).includes('tools') &&
						(m.capabilities ?? []).includes('streaming')
				)
				.map((m) => ({ id: m.id, label: m.info?.name ?? m.id, providerId: PROVIDER_ID }));
		}
	});

/**
 * AI/ML API provider definition for the AI chat engine.
 *
 * Registered with the {@link AiProviderRegistry} by {@link AiProviderAimlapiPlugin}. Chat goes through
 * the ESM-only `@ai-sdk/openai-compatible` package (the API is OpenAI-shaped), loaded lazily via
 * `importEsm` so this CommonJS-compiled plugin never `require()`s it at module load time.
 */
export const aimlapiProviderDefinition: IAiChatProviderDefinition = {
	id: PROVIDER_ID,
	label: 'AI/ML API',
	apiKeyEnvVars: ['AIMLAPI_API_KEY'],
	baseUrlEnvVar: 'AIMLAPI_BASE_URL',
	models: MODELS,
	defaultModel: 'anthropic/claude-sonnet-5',
	listModels: listCatalogue,
	defaultBaseUrl: DEFAULT_BASE_URL,
	order: 35,
	websiteUrl: 'https://aimlapi.com',
	apiKeysUrl: 'https://aimlapi.com/app/keys',

	/**
	 * Create an AI/ML API `LanguageModel` for the given model id and credentials.
	 *
	 * @param modelId AI/ML API model id (e.g. 'anthropic/claude-sonnet-5').
	 * @param credentials Resolved credentials (tenant BYOK or environment).
	 */
	async createModel(modelId: string, credentials: IAiProviderCredentials) {
		const { createOpenAICompatible } =
			await importEsm<typeof import('@ai-sdk/openai-compatible')>('@ai-sdk/openai-compatible');
		const provider = createOpenAICompatible({
			name: PROVIDER_ID,
			baseURL: credentials.baseUrl || DEFAULT_BASE_URL,
			// A tenant base URL gets the SSRF egress guard on chat traffic too (GHSA-w3mx-m5cr-3gxp).
			fetch: createAiProviderSdkFetch(credentials),
			apiKey: credentials.apiKey
		});
		return provider.chatModel(modelId);
	}
};
