import * as platform from '@gauzy/core';
import * as embedding from './embedding/embedding.service';
import * as errors from './errors';
import { IDocumentVectorStore } from './vector-store/vector-store.interface';
import * as registry from './vector-store/vector-store.registry';

/**
 * The provider-independent parts of the knowledge pipeline moved into the core knowledge-embedding seam. Each old
 * path of this plugin must hand out the very same class or function as `@gauzy/core`: a copy would split the
 * process-wide registry in two and make an `instanceof` check on a pipeline error fail across the two.
 */
describe('knowledge-embedding re-exports', () => {
	it('hands out the core pipeline error classes and classifier from the old errors path', () => {
		expect(errors.DocsTransientError).toBe(platform.DocsTransientError);
		expect(errors.DocsPermanentError).toBe(platform.DocsPermanentError);
		expect(errors.isTransientError).toBe(platform.isTransientError);
	});

	it('hands out the core embedding service from the old embedding path', () => {
		expect(embedding.EmbeddingService).toBe(platform.EmbeddingService);
	});

	it('keeps the error class names the pipeline and its logs rely on', () => {
		expect(new errors.DocsTransientError('socket hang up').name).toBe('DocsTransientError');
		expect(new errors.DocsPermanentError('corrupt file').name).toBe('DocsPermanentError');
	});

	describe('vector-store registry', () => {
		const availableStore = (id: string): IDocumentVectorStore => ({
			id,
			isAvailable: jest.fn().mockResolvedValue(true),
			upsertChunks: jest.fn(),
			deleteByDocument: jest.fn(),
			query: jest.fn().mockResolvedValue([])
		});

		afterEach(() => {
			platform.DocumentVectorStoreRegistry.clear();
			delete process.env['GAUZY_DOCS_VECTOR_STORE'];
		});

		it('hands out the core registry from the old registry path', () => {
			expect(registry.DocumentVectorStoreRegistry).toBe(platform.DocumentVectorStoreRegistry);
		});

		it('shares one set of stores between the plugin and every other core consumer', async () => {
			const store = availableStore('pgvector');
			registry.DocumentVectorStoreRegistry.register(store);

			expect(await platform.DocumentVectorStoreRegistry.resolve()).toBe(store);
		});

		it('honors the plugin pin on a resolution made through core', async () => {
			platform.DocumentVectorStoreRegistry.register(availableStore('pgvector'));
			platform.DocumentVectorStoreRegistry.register(availableStore('custom'));
			process.env['GAUZY_DOCS_VECTOR_STORE'] = 'custom';

			expect((await platform.DocumentVectorStoreRegistry.resolve())?.id).toBe('custom');
		});
	});
});
