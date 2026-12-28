import {
	ID,
	IDocument,
	IDocumentFileKind,
	IDocumentRecordAction,
	IRecordRef,
	IViewer,
	UserTypeEnum
} from '@gauzy/contracts';
import {
	documentFileKindOf,
	documentRecordActionOf,
	registerDocumentFileKinds,
	registerDocumentRecordActions,
	registeredDocumentFileKinds,
	registeredDocumentRecordActions,
	withdrawDocumentFileKinds,
	withdrawDocumentRecordActions
} from './index';

const MARIE: IViewer = {
	tenantId: '1f0a2b30-0000-4000-8000-000000000001',
	userId: '1f0a2b30-0000-4000-8000-000000000002',
	organizationIds: ['1f0a2b30-0000-4000-8000-000000000003'],
	permissions: ['DOCS_READ'],
	userType: UserTypeEnum.INTERNAL
};

/** A drawing kind, with the parts of it a case is about. */
function drawing(parts: Partial<IDocumentFileKind> = {}): IDocumentFileKind {
	return {
		key: 'drawing',
		labelKey: 'DRAWINGS.FILE_KIND',
		icon: 'edit-2-outline',
		mimeTypes: ['image/svg+xml'],
		extensions: ['svg'],
		canCreate: false,
		openRoute: '/pages/drawings/:id',
		...parts
	};
}

/** An expense made from a receipt, with the parts of it a case is about. */
function expenseFromReceipt(parts: Partial<IDocumentRecordAction> = {}): IDocumentRecordAction {
	return {
		key: 'expense.from-receipt',
		recordType: 'Expense',
		labelKey: 'EXPENSES.FROM_RECEIPT',
		mimeTypes: ['image/*', 'application/pdf'],
		create: async (documentId) => ({ recordType: 'Expense', recordId: documentId }),
		...parts
	};
}

afterEach(() => {
	withdrawDocumentFileKinds(registeredDocumentFileKinds().map(({ key }) => key));
	withdrawDocumentRecordActions(registeredDocumentRecordActions().map(({ key }) => key));
});

describe('document file kinds', () => {
	it('are none until a package registers one', () => {
		expect(registeredDocumentFileKinds()).toEqual([]);
		expect(documentFileKindOf('drawing')).toBeUndefined();
	});

	it('are listed in the order they were registered and found by key', () => {
		registerDocumentFileKinds([drawing(), drawing({ key: 'board' })]);
		registerDocumentFileKinds([drawing({ key: 'agenda' })]);

		expect(registeredDocumentFileKinds().map(({ key }) => key)).toEqual(['drawing', 'board', 'agenda']);
		expect(documentFileKindOf('board')).toMatchObject({ key: 'board', extensions: ['svg'] });
	});

	it('refuse a key that is taken, and keep the first', () => {
		registerDocumentFileKinds([drawing({ icon: 'first' })]);

		expect(() => registerDocumentFileKinds([drawing({ icon: 'second' })])).toThrow(
			'The document file kind "drawing" is declared twice.'
		);
		expect(documentFileKindOf('drawing').icon).toBe('first');
	});

	it('register nothing of a batch with one bad kind', () => {
		expect(() => registerDocumentFileKinds([drawing({ key: 'board' }), drawing(), drawing()])).toThrow(
			'declared twice'
		);

		expect(registeredDocumentFileKinds()).toEqual([]);
	});

	it.each([
		['a key in capitals', { key: 'Drawing' }, 'is not the key of a document file kind'],
		['a key longer than its column', { key: 'd'.repeat(33) }, 'at most 32 characters'],
		['a blank file it cannot make', { canCreate: true }, 'needs createBlank'],
		['an extension with its dot', { extensions: ['.svg'] }, 'without the dot'],
		['a malformed content type', { mimeTypes: ['svg'] }, 'is not a lower-case content type'],
		['a route without the document', { openRoute: '/pages/drawings' }, 'needs a route that opens one document'],
		['a route with another parameter', { openRoute: '/pages/drawings/:identifier' }, 'needs a route that opens one']
	])('refuse %s', (_name, parts, message) => {
		expect(() => registerDocumentFileKinds([drawing(parts)])).toThrow(message);
	});

	it('may have more of the route after the document', () => {
		registerDocumentFileKinds([drawing({ openRoute: '/pages/drawings/:id/edit' })]);

		expect(documentFileKindOf('drawing').openRoute).toBe('/pages/drawings/:id/edit');
	});

	it('cannot be changed by who registered them or who reads them', () => {
		const extensions = ['svg'];
		registerDocumentFileKinds([drawing({ extensions })]);
		extensions.push('png');

		const [read] = registeredDocumentFileKinds();
		expect(read.extensions).toEqual(['svg']);
		expect(() => (read.extensions as string[]).push('png')).toThrow(TypeError);
		expect(() => Object.assign(read, { icon: 'other' })).toThrow(TypeError);
	});

	it('keep the methods of a registered instance', async () => {
		class DrawingKind implements IDocumentFileKind {
			readonly key = 'drawing';
			readonly labelKey = 'DRAWINGS.FILE_KIND';
			readonly icon = 'edit-2-outline';
			readonly mimeTypes = ['image/svg+xml'];
			readonly extensions = ['svg'];
			readonly canCreate = true;
			readonly openRoute = '/pages/drawings/:id';

			async createBlank() {
				return { mimeType: this.mimeTypes[0], fileName: `drawing.${this.extensions[0]}` };
			}

			async extractText(document: IDocument) {
				return `${this.key}: ${document.name}`;
			}
		}
		registerDocumentFileKinds([new DrawingKind()]);

		const kind = documentFileKindOf('drawing');
		await expect(kind.createBlank({ viewer: MARIE })).resolves.toEqual({
			mimeType: 'image/svg+xml',
			fileName: 'drawing.svg'
		});
		await expect(kind.extractText({ name: 'Floor plan' } as IDocument)).resolves.toBe('drawing: Floor plan');
	});
});

describe('document record actions', () => {
	it('are none until a package registers one', () => {
		expect(registeredDocumentRecordActions()).toEqual([]);
		expect(documentRecordActionOf('expense.from-receipt')).toBeUndefined();
	});

	it('are listed, found by key, and create the record for the viewer', async () => {
		const create = jest.fn<Promise<IRecordRef>, [ID, IViewer]>(async (documentId) => ({
			recordType: 'Expense',
			recordId: `expense-of-${documentId}`
		}));
		registerDocumentRecordActions([expenseFromReceipt({ create })]);

		expect(registeredDocumentRecordActions().map(({ key }) => key)).toEqual(['expense.from-receipt']);
		await expect(documentRecordActionOf('expense.from-receipt').create('receipt', MARIE)).resolves.toEqual({
			recordType: 'Expense',
			recordId: 'expense-of-receipt'
		});
		expect(create).toHaveBeenCalledWith('receipt', MARIE);
	});

	it('refuse a key that is taken, and register nothing of that batch', () => {
		registerDocumentRecordActions([expenseFromReceipt()]);

		expect(() =>
			registerDocumentRecordActions([expenseFromReceipt({ key: 'bill.from-invoice' }), expenseFromReceipt()])
		).toThrow('The document record action "expense.from-receipt" is declared twice.');
		expect(registeredDocumentRecordActions()).toHaveLength(1);
	});

	it('refuse an action without a record type or with a malformed content type', () => {
		expect(() => registerDocumentRecordActions([expenseFromReceipt({ recordType: '' })])).toThrow(
			'needs the type of the record it creates'
		);
		expect(() => registerDocumentRecordActions([expenseFromReceipt({ mimeTypes: ['Image/PNG'] })])).toThrow(
			'is not a lower-case content type'
		);
	});

	it('share no key with the file kinds', () => {
		registerDocumentFileKinds([drawing({ key: 'expense.from-receipt' })]);

		expect(() => registerDocumentRecordActions([expenseFromReceipt()])).not.toThrow();
	});
});
