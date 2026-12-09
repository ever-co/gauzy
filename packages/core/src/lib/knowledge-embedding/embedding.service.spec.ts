import { DocsPermanentError, DocsTransientError } from './errors';
import { IEmbeddingModelSource, IEmbeddingSdk, IResolvedEmbeddingModel } from './embedding-model-source';
import { EmbeddingService } from './embedding.service';

/**
 * The embedding service runs over the model source and the batch size it is given: it splits the texts into provider
 * calls, checks every vector against the model's pinned dimensions, and reports the usage of each call.
 */
describe('EmbeddingService', () => {
	const resolved: IResolvedEmbeddingModel = {
		model: { name: 'acme-embedding-model' },
		providerId: 'acme-ai',
		modelId: 'acme-embed-small',
		dims: 3
	};
	const scope = { tenantId: 'tenant-acme', organizationId: 'org-acme' };
	const texts = ['Invoice terms', 'Payment due in 30 days', 'Late fee', 'Delivery address', 'Signed by Marie'];

	const vectorOf = (text: string): number[] => [text.length, 0, 1];

	const fakeSdk = (): IEmbeddingSdk => ({
		embedMany: jest.fn(async ({ values }) => ({ embeddings: values.map(vectorOf), usage: { tokens: 7 } }))
	});

	const fakeSource = (sdk: IEmbeddingSdk | null): IEmbeddingModelSource => ({
		resolveEmbeddingModel: jest.fn().mockResolvedValue(resolved),
		loadAiSdk: jest.fn().mockResolvedValue(sdk),
		emitUsage: jest.fn()
	});

	const batchesOf = (size: number) => ({ embedBatchSize: () => size });

	it('resolves the tenant model through the model source', async () => {
		const source = fakeSource(fakeSdk());
		const service = new EmbeddingService(source, batchesOf(64));

		await expect(service.resolve('tenant-acme')).resolves.toBe(resolved);
		expect(source.resolveEmbeddingModel).toHaveBeenCalledWith('tenant-acme');
	});

	it('splits the texts into provider calls of the batch size it is given, in order', async () => {
		const sdk = fakeSdk();
		const service = new EmbeddingService(fakeSource(sdk), batchesOf(2));

		await expect(service.embedBatch(resolved, texts, scope)).resolves.toEqual(texts.map(vectorOf));
		expect(sdk.embedMany).toHaveBeenCalledTimes(3);
	});

	it('never sends more than 64 inputs in one provider call', async () => {
		const sdk = fakeSdk();
		const service = new EmbeddingService(fakeSource(sdk), batchesOf(500));

		await service.embedBatch(resolved, Array(65).fill('Invoice terms'), scope);

		expect(sdk.embedMany).toHaveBeenCalledTimes(2);
	});

	it('reports the provider usage of every call through the model source', async () => {
		const source = fakeSource(fakeSdk());
		const service = new EmbeddingService(source, batchesOf(64));

		await service.embedBatch(resolved, texts, scope, 'docs-query-embed');

		expect(source.emitUsage).toHaveBeenCalledWith(
			expect.objectContaining({
				tenantId: 'tenant-acme',
				feature: 'docs-query-embed',
				providerId: 'acme-ai',
				model: 'acme-embed-small',
				inputTokens: 7,
				estimated: false,
				success: true
			})
		);
	});

	it('refuses a vector whose length is not the pinned dimension count', async () => {
		const sdk: IEmbeddingSdk = { embedMany: jest.fn().mockResolvedValue({ embeddings: [[1, 2]] }) };
		const service = new EmbeddingService(fakeSource(sdk), batchesOf(64));

		await expect(service.embedBatch(resolved, ['Invoice terms'], scope)).rejects.toBeInstanceOf(DocsPermanentError);
	});

	it('reports a failed call as an estimate and rethrows the provider error', async () => {
		const failure = new Error('provider unavailable');
		const source = fakeSource({ embedMany: jest.fn().mockRejectedValue(failure) });
		const service = new EmbeddingService(source, batchesOf(64));

		await expect(service.embedBatch(resolved, ['Invoice terms'], scope)).rejects.toBe(failure);
		expect(source.emitUsage).toHaveBeenCalledWith(expect.objectContaining({ estimated: true, success: false }));
	});

	it('throws a transient error when the model source loads no AI SDK', async () => {
		const service = new EmbeddingService(fakeSource(null), batchesOf(64));

		await expect(service.embedBatch(resolved, ['Invoice terms'], scope)).rejects.toBeInstanceOf(DocsTransientError);
	});

	it('degrades a failed query embedding to no vector', async () => {
		const service = new EmbeddingService(fakeSource(null), batchesOf(64));

		await expect(service.embedQuery(resolved, 'late fee', scope)).resolves.toBeNull();
	});

	it('resolves no model and loads no AI SDK when nothing is bound', async () => {
		const service = new EmbeddingService();

		await expect(service.resolve('tenant-acme')).resolves.toBeNull();
		await expect(service.embedBatch(resolved, ['Invoice terms'], scope)).rejects.toBeInstanceOf(DocsTransientError);
	});
});
