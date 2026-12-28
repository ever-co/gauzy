import { randomUUID } from 'node:crypto';
import {
	BusinessDocumentState,
	DocumentNaming,
	DocumentNumberOn,
	IBusinessDocumentLineSnapshot,
	IBusinessDocumentSnapshot,
	IBusinessDocumentTypeRegistration,
	ID,
	IDocumentHistoryEntry,
	IDocumentRef
} from '@gauzy/contracts';

export const ACME_ORDER = 'acme_order';

const notCalled = async (): Promise<never> => {
	throw new Error('These specs only read orders.');
};

export function orderLine(changes: Partial<IBusinessDocumentLineSnapshot> = {}): IBusinessDocumentLineSnapshot {
	return {
		sourceLineId: randomUUID(),
		lineNo: 1,
		description: 'Office chair',
		quantity: '4',
		unitPrice: '25.500000',
		netAmount: '102',
		...changes
	};
}

/** An owner of documents: its orders and their own log live in memory, and its adapter reads them. */
export class AcmeOrders {
	/** The orders by id, as the owner's table would hold them. */
	readonly orders = new Map<ID, IBusinessDocumentSnapshot>();
	/** What the owner logged on its own, by order. */
	readonly log = new Map<ID, IDocumentHistoryEntry[]>();
	/** Each reference the adapter was asked to read the log of. */
	readonly logReads: IDocumentRef[] = [];

	/** Saves an order: a new one, or a change to one it has. */
	save(ref: IDocumentRef, changes: Partial<IBusinessDocumentSnapshot> = {}): IBusinessDocumentSnapshot {
		const saved: IBusinessDocumentSnapshot = {
			ref,
			version: 1,
			documentDate: '2026-11-02',
			lines: [],
			...this.orders.get(ref.id),
			...changes
		};
		this.orders.set(ref.id, saved);
		return saved;
	}

	/** Its declaration to the engine. Its adapter checks no organization, so what refuses a foreign one is the engine. */
	registration(): IBusinessDocumentTypeRegistration {
		return {
			type: ACME_ORDER,
			owner: '@acme/plugin-orders',
			labelKey: 'ACME.ORDER',
			route: '/pages/acme/orders/:id',
			permissions: { view: 'ACME_VIEW', create: 'ACME_CREATE', confirm: 'ACME_EDIT' },
			numbering: {
				seriesKeyBase: 'ACME_ORDER',
				defaultPattern: 'SO-{YYYY}-{#####}',
				numberOn: DocumentNumberOn.CONFIRM,
				naming: DocumentNaming.SERIES,
				gapFreeAllowed: false
			},
			states: [{ key: 'PLACED', labelKey: 'ACME.PLACED', lifecycle: BusinessDocumentState.CONFIRMED }],
			hasLines: true,
			amendable: false,
			closable: false,
			holdable: false,
			adapter: {
				snapshot: async (_manager, ref) => this.order(ref.id),
				history: async (ref) => {
					this.logReads.push(ref);
					return this.log.get(ref.id) ?? [];
				},
				apply: notCalled,
				perform: notCalled
			}
		};
	}

	private order(id: ID): IBusinessDocumentSnapshot {
		const order = this.orders.get(id);
		if (!order) {
			throw new Error(`There is no order ${id}.`);
		}
		return order;
	}
}
