import { DOCS_EMBEDDING_SERVICE_OPTIONS } from './docs-embedding.options';

/**
 * The embedding service reads its batch size from the options the plugin binds; they must keep reading
 * `GAUZY_DOCS_EMBED_BATCH_SIZE` on every batch, with its default and its cap, as the service did before.
 */
describe('DOCS_EMBEDDING_SERVICE_OPTIONS', () => {
	afterEach(() => {
		delete process.env['GAUZY_DOCS_EMBED_BATCH_SIZE'];
	});

	it('passes GAUZY_DOCS_EMBED_BATCH_SIZE, read again on every batch', () => {
		process.env['GAUZY_DOCS_EMBED_BATCH_SIZE'] = '16';
		expect(DOCS_EMBEDDING_SERVICE_OPTIONS.embedBatchSize()).toBe(16);

		process.env['GAUZY_DOCS_EMBED_BATCH_SIZE'] = '8';
		expect(DOCS_EMBEDDING_SERVICE_OPTIONS.embedBatchSize()).toBe(8);
	});

	it('keeps the default of 64 when the variable is unset', () => {
		delete process.env['GAUZY_DOCS_EMBED_BATCH_SIZE'];

		expect(DOCS_EMBEDDING_SERVICE_OPTIONS.embedBatchSize()).toBe(64);
	});

	it('keeps the cap of 64 on a larger value', () => {
		process.env['GAUZY_DOCS_EMBED_BATCH_SIZE'] = '500';

		expect(DOCS_EMBEDDING_SERVICE_OPTIONS.embedBatchSize()).toBe(64);
	});
});
