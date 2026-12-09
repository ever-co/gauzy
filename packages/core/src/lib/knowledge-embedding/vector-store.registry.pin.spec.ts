import { DocumentVectorStoreRegistry } from './vector-store.registry';
import { IDocumentVectorStore } from './vector-store.interface';

/**
 * The pinned store is an option the registry is given at boot and reads on every resolution; with no pin, the first
 * available store in registration order wins.
 */
describe('DocumentVectorStoreRegistry pin option', () => {
	const availableStore = (id: string): IDocumentVectorStore => ({
		id,
		isAvailable: jest.fn().mockResolvedValue(true),
		upsertChunks: jest.fn(),
		deleteByDocument: jest.fn(),
		query: jest.fn().mockResolvedValue([])
	});

	const resolvedId = async (): Promise<string | undefined> => (await DocumentVectorStoreRegistry.resolve())?.id;

	beforeEach(() => {
		DocumentVectorStoreRegistry.register(availableStore('pgvector'));
		DocumentVectorStoreRegistry.register(availableStore('lexical'));
	});

	afterEach(() => {
		DocumentVectorStoreRegistry.clear();
		DocumentVectorStoreRegistry.configure({});
	});

	it('resolves the pinned store it was given', async () => {
		DocumentVectorStoreRegistry.configure({ pinnedStoreId: () => 'lexical' });

		expect(await resolvedId()).toBe('lexical');
	});

	it('resolves the first available store when no pin was given', async () => {
		DocumentVectorStoreRegistry.configure({});

		expect(await resolvedId()).toBe('pgvector');
	});

	it('reads the pin again on every resolution', async () => {
		let pinned = 'lexical';
		DocumentVectorStoreRegistry.configure({ pinnedStoreId: () => pinned });
		expect(await resolvedId()).toBe('lexical');

		pinned = 'pgvector';
		expect(await resolvedId()).toBe('pgvector');
	});

	it('keeps the pin when the stores are cleared', async () => {
		DocumentVectorStoreRegistry.configure({ pinnedStoreId: () => 'lexical' });
		DocumentVectorStoreRegistry.clear();
		DocumentVectorStoreRegistry.register(availableStore('pgvector'));
		DocumentVectorStoreRegistry.register(availableStore('lexical'));

		expect(await resolvedId()).toBe('lexical');
	});
});
