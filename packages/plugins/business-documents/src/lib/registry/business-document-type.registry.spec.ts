// The core barrel boots the whole application graph; the registry reaches only the day rules its pattern check imports.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/recurrence/recurrence.rules'));

import {
	BusinessDocumentState,
	ChangeSetFieldKind,
	ChangeSetStore,
	DocumentCopyPart,
	DocumentEffectArea,
	DocumentLinkKind,
	DocumentMergePolicy,
	DocumentNaming,
	DocumentNumberOn,
	DocumentRollUp,
	DocumentToleranceMode,
	IBusinessDocumentAdapter,
	IBusinessDocumentTypeRegistration,
	TotalsStage
} from '@gauzy/contracts';
import { BusinessDocumentTypeRegistry } from './business-document-type.registry';

const notCalled = async (): Promise<never> => {
	throw new Error('The registry calls no adapter.');
};

const ADAPTER: IBusinessDocumentAdapter = { snapshot: notCalled, apply: notCalled, perform: notCalled };

/** A type that declares only what every type must. */
function quotation(changes: object = {}): IBusinessDocumentTypeRegistration {
	return {
		type: 'acme_quotation',
		owner: '@acme/plugin-orders',
		labelKey: 'ACME.QUOTATION',
		route: '/pages/acme/quotations/:id',
		permissions: { view: 'ACME_VIEW', create: 'ACME_CREATE', confirm: 'ACME_EDIT' },
		numbering: {
			seriesKeyBase: 'ACME_QUOTATION',
			defaultPattern: 'QU-{YYYY}-{#####}',
			numberOn: DocumentNumberOn.CREATE,
			naming: DocumentNaming.SERIES,
			gapFreeAllowed: false
		},
		hasLines: true,
		amendable: false,
		closable: false,
		holdable: false,
		adapter: ADAPTER,
		...changes
	};
}

/** A type that declares every optional part. */
function order(changes: object = {}): IBusinessDocumentTypeRegistration {
	return quotation({
		type: 'acme_order',
		permissions: {
			view: 'ACME_VIEW',
			create: 'ACME_CREATE',
			confirm: 'ACME_EDIT',
			cancel: 'ACME_CANCEL',
			amend: 'ACME_EDIT',
			close: 'ACME_EDIT'
		},
		states: [{ key: 'PLACED', labelKey: 'ACME.PLACED', lifecycle: BusinessDocumentState.CONFIRMED }],
		sources: [
			{
				from: 'acme_quotation',
				kind: DocumentLinkKind.QUOTES,
				rollUp: DocumentRollUp.ORDERED,
				lineLevel: true,
				tolerance: DocumentToleranceMode.APPLY,
				merge: DocumentMergePolicy.BY_PARTY_CURRENCY,
				bulk: true,
				copy: [DocumentCopyPart.TERMS, DocumentCopyPart.NOTES]
			}
		],
		changeSet: {
			fields: [{ path: 'notes', labelKey: 'ACME.NOTES', kind: ChangeSetFieldKind.FREE }],
			lineFields: ['quantity'],
			addLines: true,
			removeLines: true,
			store: ChangeSetStore.OWNER
		},
		returns: { of: ['acme_order'], standalone: false },
		linkStores: [{ from: 'acme_quotation', kind: DocumentLinkKind.BILLS }],
		amendable: true,
		closable: true,
		holdable: true,
		totals: { stages: [TotalsStage.LINES, TotalsStage.TAXES, TotalsStage.TOTALS] },
		effects: [DocumentEffectArea.STOCK],
		recurrence: { dateFields: ['documentDate'] },
		counterpart: { type: 'acme_purchase' },
		background: { confirm: { aboveLines: 200 }, cancel: 'ALWAYS' },
		adapter: {
			...ADAPTER,
			createFrom: notCalled,
			copy: notCalled,
			applyChangeSet: notCalled,
			proposeChangeSet: notCalled,
			link: notCalled
		},
		...changes
	});
}

/** The one source of `order()` with some members changed. */
function source(changes: object): object {
	return { sources: [{ ...order().sources?.[0], ...changes }] };
}

function numbering(changes: object): object {
	return { numbering: { ...quotation().numbering, ...changes } };
}

function changeSet(changes: object): object {
	return { changeSet: { ...order().changeSet, ...changes } };
}

/** The adapter of `order()` without one method. */
function adapterWithout(method: keyof IBusinessDocumentAdapter): object {
	return { adapter: { ...order().adapter, [method]: undefined } };
}

describe('BusinessDocumentTypeRegistry', () => {
	let registry: BusinessDocumentTypeRegistry;

	beforeEach(() => {
		registry = new BusinessDocumentTypeRegistry();
	});

	it('hands back each registered type with its adapter, in registration order', () => {
		const quotations = quotation();
		const orders = order();

		registry.register(quotations);
		registry.register(orders);

		expect(registry.list()).toEqual([quotations, orders]);
		expect(registry.get('acme_order')).toBe(orders);
		expect(registry.get('acme_order')?.adapter).toBe(orders.adapter);
		expect(registry.has('acme_order')).toBe(true);
	});

	it('knows no type nobody registered', () => {
		expect(registry.list()).toEqual([]);
		expect(registry.get('acme_order')).toBeUndefined();
		expect(registry.has('acme_order')).toBe(false);
	});

	it('hands out a list of its own: changing it registers and removes nothing', () => {
		registry.register(quotation());

		registry.list().pop();

		expect(registry.has('acme_quotation')).toBe(true);
		expect(registry.list()).toHaveLength(1);
	});

	it('takes a type before the types its links name, so owners may load in any order', () => {
		expect(() => registry.register(order())).not.toThrow();
	});

	it('refuses a key already registered, naming both owners, and keeps the first registration', () => {
		const first = quotation();
		registry.register(first);

		expect(() => registry.register(quotation({ owner: '@acme/plugin-crm' }))).toThrow(
			'The document type "acme_quotation" of @acme/plugin-crm cannot be registered: @acme/plugin-orders already registered that key.'
		);
		expect(registry.get('acme_quotation')).toBe(first);
	});

	it.each<[reason: string, registration: IBusinessDocumentTypeRegistration]>([
		// What every type must declare.
		['type is missing', quotation({ type: ' ' })],
		['type starts with a small letter', quotation({ type: 'acme.quotation' })],
		['type starts with a small letter', quotation({ type: 'a'.repeat(65) })],
		['owner is missing', quotation({ owner: '' })],
		['labelKey is missing', quotation({ labelKey: undefined })],
		['route is missing', quotation({ route: undefined })],
		['permissions.view is missing', quotation({ permissions: undefined })],
		['permissions.create is missing', quotation({ permissions: { view: 'V', confirm: 'E' } })],
		['permissions.confirm is missing', quotation({ permissions: { view: 'V', create: 'C' } })],
		['hasLines is neither true nor false', quotation({ hasLines: undefined })],
		['amendable is neither true nor false', quotation({ amendable: undefined })],
		['closable is neither true nor false', quotation({ closable: undefined })],
		['holdable is neither true nor false', quotation({ holdable: undefined })],
		// Numbering.
		['numbering is missing', quotation({ numbering: undefined })],
		['numbering.seriesKeyBase is missing', quotation(numbering({ seriesKeyBase: '' }))],
		['numbering.seriesKeyBase holds no "@"', quotation(numbering({ seriesKeyBase: 'ACME@2026' }))],
		['numbering.seriesKeyBase holds no "@"', quotation(numbering({ seriesKeyBase: 'A'.repeat(97) }))],
		['numbering.defaultPattern cannot number a document', quotation(numbering({ defaultPattern: undefined }))],
		['The pattern "QU-{YYYY}" has no counter', quotation(numbering({ defaultPattern: 'QU-{YYYY}' }))],
		['unknown numbering moment "SEND"', quotation(numbering({ numberOn: 'SEND' }))],
		['numbering.naming is missing', quotation(numbering({ naming: undefined }))],
		['numbering.gapFreeAllowed is neither', quotation(numbering({ gapFreeAllowed: undefined }))],
		// Links and roll-ups.
		['sources[0].from is missing', order(source({ from: '' }))],
		['sources[0].kind names the unknown link kind "SHIPS"', order(source({ kind: 'SHIPS' }))],
		['sources[0].kind is missing', order(source({ kind: undefined }))],
		['sources[0].rollUp names the unknown roll-up "SHIPPED"', order(source({ rollUp: 'SHIPPED' }))],
		['sources[0].lineLevel is neither true nor false', order(source({ lineLevel: undefined }))],
		['unknown tolerance mode "SOME"', order(source({ tolerance: 'SOME' }))],
		['unknown merge policy "ALWAYS"', order(source({ merge: 'ALWAYS' }))],
		['unknown part "TOTALS"', order(source({ copy: ['TOTALS'] }))],
		['returns.of is missing', order({ returns: { standalone: true } })],
		['a type of returns.of is missing', order({ returns: { of: [''], standalone: true } })],
		['returns.standalone is neither true nor false', order({ returns: { of: ['acme_order'] } })],
		['linkStores[0].kind names the unknown link kind "OWNS"', order({ linkStores: [{ from: 'a', kind: 'OWNS' }] })],
		// The other optional parts.
		['states[0].labelKey is missing', order({ states: [{ key: 'PLACED', lifecycle: 'CONFIRMED' }] })],
		['unknown lifecycle state "OPEN"', order({ states: [{ key: 'A', labelKey: 'A', lifecycle: 'OPEN' }] })],
		['states has "PLACED" twice', order({ states: [order().states?.[0], order().states?.[0]] })],
		['changeSet.fields is missing', order(changeSet({ fields: undefined }))],
		['changeSet.lineFields is missing', order(changeSet({ lineFields: undefined }))],
		['unknown field kind "OPEN"', order(changeSet({ fields: [{ path: 'a', labelKey: 'A', kind: 'OPEN' }] }))],
		['unknown stage "SHIPPING"', order({ totals: { stages: ['SHIPPING'] } })],
		['unknown area "PAYROLL"', order({ effects: ['PAYROLL'] })],
		['recurrence.dateFields is missing', order({ recurrence: { dateFields: [] } })],
		['counterpart.type is missing', order({ counterpart: {} })],
		['background.confirm is neither ALWAYS nor', order({ background: { confirm: { aboveLines: -1 } } })],
		['background.cancel is neither ALWAYS nor', order({ background: { cancel: 'NEVER' } })],
		// What a declared part needs from the owner.
		['permissions.amend of an amendable type is missing', order({ permissions: quotation().permissions })],
		['permissions.close of a closable type is missing', order({ permissions: quotation().permissions })],
		['adapter is missing', order({ adapter: undefined })],
		['adapter.snapshot is missing', order(adapterWithout('snapshot'))],
		['adapter.apply is missing', order(adapterWithout('apply'))],
		['adapter.perform is missing', order(adapterWithout('perform'))],
		['adapter.createFrom is missing, which a bulk conversion needs', order(adapterWithout('createFrom'))],
		['adapter.copy is missing, which an amendable type needs', order(adapterWithout('copy'))],
		['adapter.copy is missing, which a type that recurs needs', order(adapterWithout('copy'))],
		['adapter.applyChangeSet is missing', order(adapterWithout('applyChangeSet'))],
		['adapter.proposeChangeSet is missing', order(adapterWithout('proposeChangeSet'))],
		['adapter.link is missing', order(adapterWithout('link'))]
	])('refuses a registration with the reason "%s"', (reason, registration) => {
		expect(() => registry.register(registration)).toThrow(reason);
		expect(registry.list()).toEqual([]);
	});

	it('names every reason at once, so an owner corrects them in one go', () => {
		const registration = order({ route: '', ...source({ kind: 'SHIPS', rollUp: 'SHIPPED' }) });

		expect(() => registry.register(registration)).toThrow(
			'The document type "acme_order" of @acme/plugin-orders cannot be registered: route is missing; ' +
				'sources[0].kind names the unknown link kind "SHIPS"; ' +
				'sources[0].rollUp names the unknown roll-up "SHIPPED".'
		);
	});

	it('refuses a registration that is not there', () => {
		expect(() => registry.register(undefined as unknown as IBusinessDocumentTypeRegistration)).toThrow(
			'the registration is missing'
		);
	});
});
