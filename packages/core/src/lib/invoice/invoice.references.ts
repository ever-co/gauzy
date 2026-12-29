import { PlainReferenceColumns } from '../core/crud/plain-reference-ownership.helper';

/** The ids an invoice holds of rows it has no relation to: the client it names and its payment term. */
export const INVOICE_REFERENCES: PlainReferenceColumns = {
	organizationContactId: 'organization_contact',
	paymentTermId: 'payment_term'
};

/** The ordered line a bill line settles, which the line has no relation to. */
export const INVOICE_ITEM_REFERENCES: PlainReferenceColumns = {
	purchaseOrderLineId: 'purchase_order_line'
};
