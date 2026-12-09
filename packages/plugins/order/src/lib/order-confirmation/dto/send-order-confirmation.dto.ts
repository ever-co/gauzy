/**
 * The body of an order confirmation resend: it names nothing. The confirmation goes to the order's own address and
 * never to one the caller chooses, so the route cannot email an order's contents to an arbitrary address; the route
 * refuses a body that names any field, `email` included.
 */
export class SendOrderConfirmationDTO {}
