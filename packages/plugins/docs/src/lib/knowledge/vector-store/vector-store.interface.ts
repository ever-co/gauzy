/**
 * The vector-store contract moved into the core knowledge-embedding seam; this path keeps every existing import.
 */
export type {
	IDocumentVectorStore,
	IVectorStoreChunk,
	IVectorStoreHit,
	IVectorStoreQuery,
	IVectorStoreQueryFilters,
	IVectorStoreScope
} from '@gauzy/core';
