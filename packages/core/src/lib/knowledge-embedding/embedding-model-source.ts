import { ID } from '@gauzy/contracts';

/** The usage tags an embedding call reports under. */
export type EmbeddingUsageFeature = 'docs-embed' | 'docs-query-embed';

/**
 * A resolved embedding-model handle. The model stays opaque here: only the AI SDK the model source loads reads it.
 */
export interface IResolvedEmbeddingModel {
	model: unknown;
	providerId: string;
	modelId: string;
	dims: number;
}

/** The one AI SDK call the embedding service makes. */
export interface IEmbeddingSdk {
	embedMany(options: {
		model: unknown;
		values: string[];
		providerOptions?: unknown;
	}): Promise<{ embeddings: number[][]; usage?: { tokens?: number } }>;
}

/** The usage report of one embedding call. No input text is ever part of it. */
export interface IEmbeddingUsage {
	tenantId: ID;
	organizationId: ID;
	feature: EmbeddingUsageFeature;
	providerId: string;
	model: string;
	/** Provider-reported; `ceil(chars/4)` estimate when absent. */
	inputTokens: number;
	outputTokens: number;
	/** True when the token counts are estimates. */
	estimated: boolean;
	durationMs: number;
	success: boolean;
}

/**
 * Where an embedding service gets its model, the AI SDK and its usage reporting from. Core never loads an AI SDK
 * itself, so it depends on none: the source does.
 */
export interface IEmbeddingModelSource {
	/** The tenant's embedding model; `null` sends the caller down its keyword-only path. */
	resolveEmbeddingModel(tenantId: ID): Promise<IResolvedEmbeddingModel | null>;
	/** The AI SDK, or `null` when it cannot be loaded. */
	loadAiSdk(): Promise<IEmbeddingSdk | null>;
	/** Reports one call's usage; must never throw. */
	emitUsage(payload: IEmbeddingUsage): void;
}

/** The injection token of the {@link IEmbeddingModelSource} an embedding service runs over. */
export const EMBEDDING_MODEL_SOURCE = Symbol('EMBEDDING_MODEL_SOURCE');

/** What an embedding service is given at boot. */
export interface IEmbeddingServiceOptions {
	/** Inputs per provider call, read on every batch (hard max 64). */
	embedBatchSize: () => number;
}

/** The injection token of the {@link IEmbeddingServiceOptions} an embedding service runs with. */
export const EMBEDDING_SERVICE_OPTIONS = Symbol('EMBEDDING_SERVICE_OPTIONS');
