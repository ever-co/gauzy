import { gql } from 'graphql-tag';

/**
 * The order domain's contribution to the one GraphQL schema.
 *
 * Only `extend type Query`, `extend type Mutation` and `extend type Subscription` blocks and the domain's own types are declared —
 * the root types belong to the core schema, and a second `type Query` block would be a duplicate
 * definition that fails the boot.
 *
 * Money is `Decimal`, never `Float`: the value is the exact decimal string a `numeric(20,6)` column
 * carries, so a value read over GraphQL and the same value read over REST are string-identical.
 *
 * The root fields declared here are the ones this package resolves. The invoice, quote and approval
 * mutations are resolved here too: the documents themselves are core invoice rows (an estimate, for a
 * quote) and the approval is a core `request_approval` row, each reached through a port the installation
 * binds to the core service, and a process that binds nothing answers those fields with the domain's own
 * `ORDER_INVOICING_UNAVAILABLE` / `ORDER_APPROVAL_UNAVAILABLE` rather than with a field that does not
 * exist.
 */
export const orderSchemaExtensions = gql`
	"An order: the immutable commercial record."
	type Order {
		id: ID!
		tenantId: ID
		organizationId: ID
		number: String!
		displayId: String
		channelId: ID!
		regionId: ID
		customerId: ID
		userId: ID
		email: String
		phone: String
		currency: String!
		currencyDecimals: Int!
		locale: String
		status: String!
		paymentStatus: String!
		fulfillmentStatus: String!
		isDraft: Boolean!
		isTest: Boolean!
		cartId: ID
		parentOrderId: ID
		invoiceId: ID
		quoteInvoiceId: ID
		source: String
		sellerCount: Int!
		itemSubtotal: Decimal!
		itemDiscountTotal: Decimal!
		itemTaxTotal: Decimal!
		shippingSubtotal: Decimal!
		shippingDiscountTotal: Decimal!
		shippingTaxTotal: Decimal!
		discountTotal: Decimal!
		taxTotal: Decimal!
		grandTotal: Decimal!
		paidTotal: Decimal!
		refundedTotal: Decimal!
		creditTotal: Decimal!
		outstandingTotal: Decimal!
		version: Int!
		placedAt: DateTime
		completedAt: DateTime
		canceledAt: DateTime
		cancelReason: String
		purchaseOrderNumber: String
		"The settlement schedule the order was placed against; null when none was agreed."
		paymentTermId: ID
		"The date the goods were promised: a cache of the lines, never authored."
		promisedAt: DateTime
		externalId: String
		metadata: JSON
		lines: [OrderLine!]
		addresses: [OrderAddress!]
		shippingMethods: [OrderShippingMethod!]
		creditLines: [OrderCreditLine!]
		changes: [OrderChange!]
		history: [OrderHistory!]
		createdAt: DateTime
		updatedAt: DateTime
	}

	"One line of an order, with the price snapshot it was bought at."
	type OrderLine {
		id: ID!
		orderId: ID!
		productId: ID
		variantId: ID
		sellerId: ID
		invoiceItemId: ID
		title: String!
		sku: String
		barcode: String
		thumbnail: String
		quantity: Decimal!
		unitPrice: Decimal!
		originalUnitPrice: Decimal!
		isTaxInclusive: Boolean!
		isDiscountable: Boolean!
		requiresShipping: Boolean!
		taxCategoryId: ID
		weight: Decimal
		position: Int!
		note: String
		warehouseId: ID
		subscriptionId: ID
		fulfilledQuantity: Decimal!
		shippedQuantity: Decimal!
		deliveredQuantity: Decimal!
		returnRequestedQuantity: Decimal!
		returnReceivedQuantity: Decimal!
		returnDismissedQuantity: Decimal!
		writtenOffQuantity: Decimal!
		"Quantity delivered beyond what was outstanding, recorded rather than clamped."
		overFulfilledQuantity: Decimal!
		"What kind of line this is: a real line, a heading or a note."
		kind: OrderLineKind!
		"Cache: the quantity actually billed, over the line's invoice links."
		invoicedQuantity: Decimal!
		"Cache: the same links with direction CREDIT."
		creditedQuantity: Decimal!
		"Derived from the billing basis and the two counters; never authored."
		invoiceStatus: OrderLineInvoiceStatus!
		"Cache: the quantity paid back, over the refund lines of succeeded refunds."
		refundedQuantity: Decimal!
		"Cache: the money paid back, in the order's currency, as a positive magnitude."
		refundedAmount: Decimal!
		"The date this line was promised to the customer."
		promisedAt: DateTime
		"The lead time the promise was computed from."
		leadTimeDays: Int
		metadata: JSON
		"Every invoice item and credit-note item this line was billed through."
		invoiceLinks: [OrderLineInvoice!]
	}

	"One line-to-invoice link: the pivot that makes a partial invoice expressible."
	type OrderLineInvoice {
		id: ID!
		orderLineId: ID!
		"The invoice item, or the credit-note item, this link records."
		invoiceItemId: ID!
		"Which way this link moves the line's counters."
		direction: OrderLineInvoiceDirection!
		"The quantity the item actually billed, in the line's unit."
		quantity: Decimal!
		"The signed amount the item carried; negative for a credit."
		amount: Decimal!
		currency: String!
		metadata: JSON
		createdAt: DateTime
		updatedAt: DateTime
	}

	"What one line's invoicing counters say, and what is left to bill."
	type OrderLineInvoicingPosition {
		"The quantity the line is invoiced against."
		basisQuantity: Decimal!
		invoicedQuantity: Decimal!
		creditedQuantity: Decimal!
		"The basis less what has been invoiced, never negative."
		toInvoiceQuantity: Decimal!
		invoiceStatus: OrderLineInvoiceStatus!
	}

	"What kind of line this is."
	enum OrderLineKind {
		"A real line: priced, fulfilled, invoiced."
		ITEM
		"A presentation heading, which carries no quantity and no price."
		SECTION
		"A free-text line between items."
		NOTE
	}

	"How much of a line has been billed."
	enum OrderLineInvoiceStatus {
		NOT_INVOICED
		PARTIALLY_INVOICED
		INVOICED
		OVER_INVOICED
	}

	"Which way a line-to-invoice link moves the counters."
	enum OrderLineInvoiceDirection {
		"A positive invoice item that bills part of the line."
		INVOICE
		"A negative credit-note item that credits part of the line."
		CREDIT
	}

	"A frozen address of an order."
	type OrderAddress {
		id: ID!
		orderId: ID!
		type: String!
		sourceAddressId: ID
		contactName: String
		company: String
		firstName: String
		lastName: String
		phone: String
		email: String
		line1: String!
		line2: String
		city: String!
		province: String
		provinceCode: String
		postalCode: String
		countryCode: String!
		countryId: ID
		latitude: Decimal
		longitude: Decimal
	}

	"A delivery choice frozen on an order."
	type OrderShippingMethod {
		id: ID!
		orderId: ID!
		shippingOptionId: ID
		name: String!
		amount: Decimal!
		isTaxInclusive: Boolean!
		taxCategoryId: ID
		position: Int!
		data: JSON
		metadata: JSON
	}

	"The totals of one committed order version."
	type OrderSummary {
		id: ID!
		orderId: ID!
		version: Int!
		totals: JSON!
		currency: String!
		reason: String
		createdAt: DateTime
	}

	"One movement of money against an order. Append-only."
	type OrderTransaction {
		id: ID!
		orderId: ID!
		amount: Decimal!
		currency: String!
		type: String!
		referenceType: String
		referenceId: ID
		description: String
		occurredAt: DateTime
		metadata: JSON
	}

	"A post-placement modification of an order."
	type OrderChange {
		id: ID!
		orderId: ID!
		"The order version this change produces when it is applied; not a version of the change itself."
		version: Int!
		changeType: String!
		status: String!
		returnId: ID
		claimId: ID
		exchangeId: ID
		subscriptionId: ID
		requestedAt: DateTime
		confirmedAt: DateTime
		declinedAt: DateTime
		canceledAt: DateTime
		note: String
		priceChange: Decimal
		isSettled: Boolean!
		metadata: JSON
		actions: [OrderChangeAction!]
		createdAt: DateTime
	}

	"One action inside a change."
	type OrderChangeAction {
		id: ID!
		changeId: ID!
		action: String!
		details: JSON
		amount: Decimal
		referenceType: String
		referenceId: ID
		ordering: Int!
		applied: Boolean!
		appliedAt: DateTime
	}

	"Money owed back to the buyer."
	type OrderCreditLine {
		id: ID!
		orderId: ID!
		version: Int!
		referenceType: String
		referenceId: ID
		amount: Decimal!
		currency: String!
		description: String
	}

	"One entry of an order's own timeline. Append-only."
	type OrderHistory {
		id: ID!
		orderId: ID!
		action: String!
		title: String
		description: String
		userId: ID
		metadata: JSON
		createdAt: DateTime
	}

	"The computed totals of an order."
	type OrderTotals {
		itemSubtotal: Decimal!
		itemDiscountTotal: Decimal!
		itemTaxTotal: Decimal!
		shippingSubtotal: Decimal!
		shippingDiscountTotal: Decimal!
		shippingTaxTotal: Decimal!
		discountTotal: Decimal!
		taxTotal: Decimal!
		grandTotal: Decimal!
		creditTotal: Decimal!
		paidTotal: Decimal!
		refundedTotal: Decimal!
		outstandingTotal: Decimal!
		currency: String!
		currencyDecimals: Int!
	}

	"A page of orders."
	type OrderConnection {
		nodes: [Order!]!
		edges: [OrderEdge!]!
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"One order in a page, with the cursor that addresses it."
	type OrderEdge {
		node: Order!
		cursor: String!
	}

	"A page of order changes."
	type OrderChangeConnection {
		nodes: [OrderChange!]!
		edges: [OrderChangeEdge!]!
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"One change in a page, with the cursor that addresses it."
	type OrderChangeEdge {
		node: OrderChange!
		cursor: String!
	}

	"A page of totals summaries."
	type OrderSummaryConnection {
		nodes: [OrderSummary!]!
		edges: [OrderSummaryEdge!]!
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"One summary in a page, with the cursor that addresses it."
	type OrderSummaryEdge {
		node: OrderSummary!
		cursor: String!
	}

	"A page of ledger transactions."
	type OrderTransactionConnection {
		nodes: [OrderTransaction!]!
		edges: [OrderTransactionEdge!]!
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"One transaction in a page, with the cursor that addresses it."
	type OrderTransactionEdge {
		node: OrderTransaction!
		cursor: String!
	}

	"A page of order timeline entries."
	type OrderHistoryConnection {
		nodes: [OrderHistory!]!
		edges: [OrderHistoryEdge!]!
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"One history entry in a page, with the cursor that addresses it."
	type OrderHistoryEdge {
		node: OrderHistory!
		cursor: String!
	}

	"A page of line-to-invoice links."
	type OrderLineInvoiceConnection {
		nodes: [OrderLineInvoice!]!
		edges: [OrderLineInvoiceEdge!]!
		totalCount: Int!
		pageInfo: PageInfo!
	}

	"One line-to-invoice link in a page, with the cursor that addresses it."
	type OrderLineInvoiceEdge {
		node: OrderLineInvoice!
		cursor: String!
	}

	input CreateOrderInput {
		channelId: ID!
		regionId: ID
		customerId: ID
		email: String
		phone: String
		currency: String!
		currencyDecimals: Int
		locale: String
		isTest: Boolean
		source: String
		"The settlement schedule the order is placed against."
		paymentTermId: ID
		externalId: String
		"Retry key: a repeat of this input under the same key is answered from the first attempt."
		idempotencyKey: String
	}

	input UpdateOrderInput {
		email: String
		phone: String
		locale: String
		"Not a field of an order: a stated note is refused (ORDER_NOTE_NOT_A_FIELD); a change carries one."
		note: String
		externalId: String
		"Recorded by cancelOrder only: a stated reason is refused (ORDER_CANCEL_REASON_NOT_WRITABLE)."
		cancelReason: String
		paymentTermId: ID
		"The version of the order this change was reasoned about; omitted, the write is refused."
		version: Int
	}

	"The request that records one line-to-invoice link."
	input OrderLineInvoiceInput {
		orderLineId: ID!
		invoiceItemId: ID!
		"Which way the link moves the counters; a bill when omitted."
		direction: OrderLineInvoiceDirection
		"The quantity the item actually billed, in the line's unit."
		quantity: Decimal!
		"The signed amount the item carried; negative for a credit."
		amount: Decimal!
		currency: String!
		"The quantity the line is invoiced against; the ordered quantity when omitted."
		basisQuantity: Decimal
		metadata: JSON
	}

	"The answer to recording a link."
	type OrderLineInvoicePayload {
		link: OrderLineInvoice
		"The line as it stands after the counters moved."
		line: OrderLine
	}

	input OrderChangeActionInput {
		action: String!
		details: JSON
		amount: Decimal
		referenceType: String
		referenceId: ID
	}

	input RequestOrderEditInput {
		orderId: ID!
		changeType: String
		note: String
		actions: [OrderChangeActionInput!]!
		"Retry key: a repeat of this input under the same key is answered from the first attempt."
		idempotencyKey: String
		"The version of the order this change was reasoned about; omitted, the change is refused."
		version: Int
	}

	"The writable surface of an order change, as the change's own update route states it."
	input UpdateOrderChangeInput {
		orderId: ID
		changeType: String
		note: String
		metadata: JSON
	}

	"The writable surface of one action inside a change, as the action's own update route states it."
	input UpdateOrderChangeActionInput {
		"The change the action belongs to, when the action is to be re-parented."
		changeId: ID
		"What the action does; the set of them is enumerated by \`order.change.action\`."
		action: String
		"The action's own payload."
		details: JSON
		"The signed money effect of the action on the order's grand total."
		amount: Decimal
		referenceType: String
		referenceId: ID
		"Where the action sits in the sequence the change is applied in."
		ordering: Int
		"Whether the apply step has run for this action."
		applied: Boolean
	}

	"The writable surface of a credit line, as the credit line's own update route states it."
	input UpdateOrderCreditLineInput {
		orderId: ID
		"The order version the credit was applied against."
		version: Int
		referenceType: String
		referenceId: ID
		"The credit, as a positive magnitude: a credit reduces what the customer owes."
		amount: Decimal
		currency: String
		description: String
	}

	extend type Query {
		"List orders of the caller's organization."
		orders(
			status: String
			paymentStatus: String
			fulfillmentStatus: String
			customerId: ID
			channelId: ID
			page: PageInput
			withDeleted: Boolean
		): OrderConnection!
		"Read one order."
		order(id: ID!): Order
		"Read one order by its human number."
		orderByNumber(number: String!): Order
		"The computed totals of one order."
		orderTotals(id: ID!): OrderTotals
		"The totals history of one order, one row per version, newest first."
		orderSummaries(orderId: ID!, page: PageInput, withDeleted: Boolean): OrderSummaryConnection!
		"The money ledger of one order."
		orderTransactions(
			orderId: ID!
			type: String
			page: PageInput
			withDeleted: Boolean
		): OrderTransactionConnection!
		"The timeline of one order."
		orderHistory(orderId: ID!, page: PageInput, withDeleted: Boolean): OrderHistoryConnection!
		"The changes of one order."
		orderChanges(orderId: ID!, status: String, page: PageInput, withDeleted: Boolean): OrderChangeConnection!
		"Read one change with its actions."
		orderChange(id: ID!): OrderChange
		"Every item and credit-note item one order line was billed through, oldest first."
		orderLineInvoices(orderLineId: ID!, page: PageInput, withDeleted: Boolean): OrderLineInvoiceConnection!
		"How much of one order line is left to bill."
		orderLineInvoicingPosition(orderLineId: ID!, basisQuantity: Decimal): OrderLineInvoicingPosition!
	}

	extend type Mutation {
		createOrder(input: CreateOrderInput!): Order!
		updateOrder(id: ID!, input: UpdateOrderInput!): Order!
		cancelOrder(id: ID!, reason: String, version: Int, idempotencyKey: String): Order!
		archiveOrder(id: ID!, version: Int): Order!
		"Completes an order whose goods are accounted for and whose money is settled; refused with ORDER_NOT_COMPLETABLE otherwise."
		completeOrder(id: ID!, version: Int, idempotencyKey: String): Order!
		placeOrder(id: ID!, version: Int, idempotencyKey: String): Order!
		confirmOrder(id: ID!, version: Int): Order!
		"""
		Places a buyer's draft order for a staff member's approval: the move \`placeOrder\` makes (DRAFT to
		PENDING), plus an approval request filed against the order through the platform's approval machinery.
		A staff member approves it with \`confirmOrder\`, which decides the request; a cancellation refuses it.
		A placed order with no open request may also file one.
		"""
		requestOrderApproval(id: ID!, note: String, version: Int, idempotencyKey: String): OrderApprovalRequestPayload!
		recalculateOrder(id: ID!, version: Int): Order!
		"""
		Issues the invoice that bills an order — the platform's own invoice, one item per billable line and per
		delivery choice, the discount and tax as the order computed them — stamps the order's \`invoiceId\` and
		records each line's link to the item that billed it. Refused when the order is already invoiced, is a
		test order, or is a draft, cancelled or archived.
		"""
		generateOrderInvoice(id: ID!, version: Int, idempotencyKey: String): Order!
		"""
		Sends the buyer a quote for a draft or placed-but-unconfirmed order: the platform's own estimate, built
		from the order as it stands and linked through \`quoteInvoiceId\`, e-mailed with its accept and decline
		links. An earlier unanswered quote is voided as superseded. The quote is recorded whether or not the
		e-mail goes; \`delivery\` says which.
		"""
		sendOrderQuote(id: ID!, version: Int, idempotencyKey: String): OrderQuoteSendPayload!
		"""
		Records the buyer's acceptance of an order's quote — the estimate's own accept flag — and confirms the
		order through its lifecycle: a draft is placed, then confirmed. Requires the approve grant, because it
		confirms the order.
		"""
		acceptOrderQuote(id: ID!, version: Int): Order!
		"""
		Records the buyer's refusal of an order's quote — the estimate is marked declined — and leaves the order
		where it is: a draft stays a draft. The order's version advances, because its quote is no longer open.
		"""
		declineOrderQuote(id: ID!, reason: String, version: Int): Order!
		"Create a change: the only way a placed order is modified."
		requestOrderEdit(input: RequestOrderEditInput!): OrderChange!
		"""
		Applies a change. The version argument is the version of the ORDER the change belongs to — the
		value the order itself carries, not the version of the change, which is the order version the
		change produces — and an order that has moved past it answers a conflict rather than applying
		the change.
		"""
		confirmOrderChange(id: ID!, version: Int, idempotencyKey: String): OrderChange!
		"Declines a change. The version argument is the version of the order the change belongs to."
		declineOrderChange(id: ID!, reason: String, version: Int): OrderChange!
		"Cancels a change. The version argument is the version of the order the change belongs to."
		cancelOrderChange(id: ID!, reason: String, version: Int): OrderChange!
		"Records a link and moves the line's counters with it, in one transaction."
		recordOrderLineInvoice(input: OrderLineInvoiceInput!): OrderLineInvoicePayload!
		"Amends a link's tenant extras; the rest of the row describes an issued document."
		updateOrderLineInvoice(id: ID!, metadata: JSON): OrderLineInvoice!
		"Removes a link and re-derives the line's counters from what remains."
		deleteOrderLineInvoice(id: ID!): DeleteOrderLineInvoicePayload!
		"Re-derives the counters of a line from its links — the reconciliation read."
		recomputeOrderLineInvoices(orderLineId: ID!, basisQuantity: Decimal): OrderLine!
		"Records one refund against a line, in as many parts as it was paid in."
		recordOrderLineRefund(input: OrderLineRefundInput!): OrderLine!
		# The recoverable lifecycle pair, one field per resource of this domain: every controller here
		# extends CrudController and overrides both inherited routes only to state a permission, so REST
		# has served a gated withdraw/restore pair over eleven resources while no field answered either
		# half of it. Each field below mirrors one of those routes — the same service method, the same
		# identifier, the same ORDERS_EDIT grant the route states.
		"Retires an order recoverably, keeping the row and its satellites."
		softDeleteOrder(id: ID!): Order!
		"Restores a soft-deleted order."
		recoverOrder(id: ID!): Order!
		"Retires a frozen address of an order recoverably."
		softDeleteOrderAddress(id: ID!): OrderAddress!
		"Restores a soft-deleted address of an order."
		recoverOrderAddress(id: ID!): OrderAddress!
		"Retires a change recoverably, keeping what it asked for and what it did."
		softDeleteOrderChange(id: ID!): OrderChange!
		"Restores a soft-deleted change."
		recoverOrderChange(id: ID!): OrderChange!
		"Retires one action of a change recoverably."
		softDeleteOrderChangeAction(id: ID!): OrderChangeAction!
		"Restores a soft-deleted action of a change."
		recoverOrderChangeAction(id: ID!): OrderChangeAction!
		"Retires a credit line recoverably, keeping what the order was reduced by."
		softDeleteOrderCreditLine(id: ID!): OrderCreditLine!
		"Restores a soft-deleted credit line."
		recoverOrderCreditLine(id: ID!): OrderCreditLine!
		"Retires one timeline entry recoverably."
		softDeleteOrderHistory(id: ID!): OrderHistory!
		"Restores a soft-deleted timeline entry."
		recoverOrderHistory(id: ID!): OrderHistory!
		"Retires an order line recoverably, keeping its price snapshot and its counters."
		softDeleteOrderLine(id: ID!): OrderLine!
		"Restores a soft-deleted order line."
		recoverOrderLine(id: ID!): OrderLine!
		"Retires a line-to-invoice link recoverably, keeping the evidence of what was billed."
		softDeleteOrderLineInvoice(id: ID!): OrderLineInvoice!
		"Restores a soft-deleted line-to-invoice link."
		recoverOrderLineInvoice(id: ID!): OrderLineInvoice!
		"Retires a delivery choice recoverably, keeping the amount the order was placed with."
		softDeleteOrderShippingMethod(id: ID!): OrderShippingMethod!
		"Restores a soft-deleted delivery choice."
		recoverOrderShippingMethod(id: ID!): OrderShippingMethod!
		"Retires one totals summary recoverably."
		softDeleteOrderSummary(id: ID!): OrderSummary!
		"Restores a soft-deleted totals summary."
		recoverOrderSummary(id: ID!): OrderSummary!
		"Retires one ledger transaction recoverably."
		softDeleteOrderTransaction(id: ID!): OrderTransaction!
		"Restores a soft-deleted ledger transaction."
		recoverOrderTransaction(id: ID!): OrderTransaction!
		# The write routes of this domain whose capability no field answered: the DELETE /:id route five of
		# its resources serve, and the update of the three whose own DTO is the resource's writable surface.
		# Each mirrors one route: the same service method, the same identifier, and the same ORDERS_EDIT grant
		# the route states. 13 §11.4 keeps every order table in one retention row — "order*, … | Indefinite |
		# Soft delete only (deletedAt); no hard delete through the API" — so each DELETE /:id route, and the
		# delete field that mirrors it, retires the row through the service's softRemove (the act of the
		# softDelete field above) and never erases it; the answer is still { id, deleted }. The ledger, the
		# timeline and the totals history declare no update and no delete field, because
		# 10-orders-payments-and-returns-spec.md §4.2 states those rows are written by the writer that owns
		# them and — for the ledger and the timeline — never edited or deleted at all.
		"""
		Retires an order (soft delete: it is kept with deletedAt set, as \`softDeleteOrder\` does, and
		\`recoverOrder\` brings it back). An order is never hard-deleted.
		"""
		deleteOrder(id: ID!): OrderDeleteResult!
		"""
		Retires a frozen address (soft delete, as \`softDeleteOrderAddress\` does; \`recoverOrderAddress\` brings it
		back). An address of an order is never hard-deleted.
		"""
		deleteOrderAddress(id: ID!): OrderDeleteResult!
		"""
		Amends a pending change's own columns. The version argument is the version of the ORDER the change
		belongs to — a change has no version of its own, because the \`version\` column on it is the order
		version the change produces — and an order that has moved past it answers a conflict.
		"""
		updateOrderChange(id: ID!, input: UpdateOrderChangeInput!, version: Int): OrderChange!
		"""
		Retires a change (soft delete, as \`softDeleteOrderChange\` does; \`recoverOrderChange\` brings it back).
		A change is the audit of a modification and is never hard-deleted, nor are the actions it carries.
		"""
		deleteOrderChange(id: ID!): OrderDeleteResult!
		"Amends one action of a pending change, before the change is applied."
		updateOrderChangeAction(id: ID!, input: UpdateOrderChangeActionInput!): OrderChangeAction!
		"""
		Retires one action of a change (soft delete, as \`softDeleteOrderChangeAction\` does;
		\`recoverOrderChangeAction\` brings it back). An action is never hard-deleted.
		"""
		deleteOrderChangeAction(id: ID!): OrderDeleteResult!
		"Amends a credit line that was applied to an order."
		updateOrderCreditLine(id: ID!, input: UpdateOrderCreditLineInput!): OrderCreditLine!
		"""
		Retires a credit line (soft delete, as \`softDeleteOrderCreditLine\` does; \`recoverOrderCreditLine\`
		brings it back). A credit line is money owed back and is never hard-deleted.
		"""
		deleteOrderCreditLine(id: ID!): OrderDeleteResult!
	}

	"The request that records one refund against an order line."
	input OrderLineRefundInput {
		orderLineId: ID!
		"The quantity paid back, as a positive magnitude."
		quantity: Decimal!
		"The money paid back, in the order currency, as a positive magnitude."
		amount: Decimal!
		"Currency of the amount; checked against the order the line belongs to."
		currency: String!
	}

	"What requesting an order's approval did: the order, placed, and the approval request filed for it."
	type OrderApprovalRequestPayload {
		"The order, placed and awaiting a decision."
		order: Order!
		"The order's version after the request: the version the next write states back."
		version: Int!
		"The approval request the decision is recorded on."
		approvalId: ID!
	}

	"What sending an order's quote did: the order, the estimate the quote is, and whether the e-mail went."
	type OrderQuoteSendPayload {
		"The order, stamped with its quote."
		order: Order!
		"The order's version after the quote was recorded: the version the next write states back."
		version: Int!
		"The estimate the quote is."
		quoteInvoiceId: ID!
		"The estimate's number."
		quoteNumber: Int!
		delivery: OrderQuoteDelivery!
	}

	"Whether the estimate e-mail was handed to the mail transport, to whom, and when it was not, why."
	type OrderQuoteDelivery {
		sent: Boolean!
		recipient: String
		"""
		Why it was not sent: NO_RECIPIENT (the order carries no e-mail), EMAIL_NOT_PREPARED,
		DOCUMENT_NOT_GENERATED, or EMAIL_NOT_SENT (the mail transport refused it — typically an installation
		with no mail server configured — or the address is of a domain the platform never emails, such as
		@example.com).
		"""
		reason: String
	}

	"What removing a link did."
	type DeleteOrderLineInvoicePayload {
		id: ID!
		deleted: Boolean!
	}

	"""
	What a delete field of one of this domain's rows did. Every one of them retires the row (soft delete:
	the row is kept with deletedAt set and its recover field brings it back); none erases it.
	One type for the domain rather than one per resource: the answer is the same two facts whatever was
	retired — which row the field named, and whether a row of the caller's was there to retire. The
	softDelete field beside each of these answers that resource's own type instead, because it answers
	the row it retired.
	"""
	type OrderDeleteResult {
		"The identifier the delete named."
		id: ID!
		"Whether a row of the caller's was there to retire; a delete of one that was not answers false."
		deleted: Boolean!
	}

	extend type Subscription {
		"""
		Every lifecycle move of an order of the caller's tenant — placed, confirmed, canceled, completed,
		archived — with the order in the state the move left it, as \`order(id:)\` reads it. Narrowed by
		\`orderId\` and by \`action\` (the move: \`placed\`, \`canceled\`, …); both only narrow what the
		credential may read. Follows the \`order.*\` facts the order service appends to the outbox, so a move is
		delivered once its transaction committed. A subscription is a notification and never a system of record:
		a move made while the client is disconnected is not replayed.
		"""
		orderChanged(orderId: ID, action: String): Order!
		"""
		A checkout completed: an order was placed. Rides \`order.placed\`. Narrowed by the cart the order was
		checked out from and by its sales channel.
		"""
		checkoutCompleted(cartId: ID, channelId: ID): Order!
	}

	extend type Mutation {
		"""
		Sends the confirmation of a confirmed, processing or completed order to its buyer again, always to the
		order's own e-mail: the caller cannot name another address. Refused with ORDER_NOT_CONFIRMED for any other
		order. Rate limited to 5 calls a minute. \`sent\` says whether the e-mail went.
		"""
		sendOrderConfirmation(id: ID!, idempotencyKey: String): OrderConfirmationDelivery!
	}

	"Whether the order confirmation e-mail was handed to the mail transport, to whom, and when it was not, why."
	type OrderConfirmationDelivery {
		sent: Boolean!
		recipient: String
		"""
		Why it was not sent: NO_RECIPIENT (the order carries no address) or EMAIL_NOT_SENT (the mail transport
		refused it, or the address is of a domain the platform never emails).
		"""
		reason: String
	}
`;
