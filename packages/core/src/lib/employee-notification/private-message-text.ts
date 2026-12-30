import { FindOperator, FindOptionsWhere, In, Not } from 'typeorm';
import { BaseEntityEnum, ID } from '@gauzy/contracts';
import { LegacyFindManyOptions, LegacyFindOneOptions, parseFindOptionsSelect } from '../core/utils';
import { EmployeeNotification } from './employee-notification.entity';

type NotificationWhere = FindOptionsWhere<EmployeeNotification>;
type NotificationFind = LegacyFindOneOptions<EmployeeNotification> | LegacyFindManyOptions<EmployeeNotification>;

/** The notices whose title quotes what one person wrote to others: "Anna sent you a message: see you at 9". */
const QUOTING_ENTITY = BaseEntityEnum.ChatMessage;

/** What stands between the sender and the quote. A name may hold it too, so a cut at the first one never leaves a quote. */
const QUOTE_SEPARATOR = ': ';

/** The columns that hold the quote. */
const TEXT_COLUMNS = ['title', 'message'];

/** The name of a column, or of an operator such as `$or`. */
const PLAIN_NAME = /^\$?\w+$/;

function isObject(value: unknown): value is object {
	return !!value && typeof value === 'object';
}

/** Any other spelling counts as the text, because an ORM may take it for the column: "e0.title", "title::text". */
function isAboutSomethingElse(name: string): boolean {
	return PLAIN_NAME.test(name) && !TEXT_COLUMNS.includes(name.toLowerCase());
}

/** Whether a condition, an order or a selection names the text, at any depth. An empty value names it too. */
function namesText(part: unknown): boolean {
	if (!isObject(part) || part instanceof FindOperator) {
		return false;
	}
	return Object.entries(part)
		.filter(([, value]) => value !== undefined)
		.some(([name, value]) => !isAboutSomethingElse(name) || namesText(value));
}

function copyOf<T extends object>(row: T): T {
	return Object.assign(Object.create(Object.getPrototypeOf(row)), row);
}

function titleWithoutQuote(title: string | null | undefined): string | null | undefined {
	return title?.split(QUOTE_SEPARATOR, 1)[0] ?? title;
}

/**
 * The notification as `readerEmployeeId` may read it: the quote of a private message only when they received it.
 *
 * A row read without its `entity` counts as one. It answers a copy, because the row read may be the one an ORM writes back.
 */
export function withoutQuoteOfOthers<T extends Partial<EmployeeNotification>>(
	notification: T,
	readerEmployeeId?: ID
): T {
	const entity = notification?.entity;
	const isQuoting = entity === QUOTING_ENTITY || entity === undefined;
	const isReceiver = !!readerEmployeeId && notification?.receiverEmployeeId === readerEmployeeId;
	if (!notification || !isQuoting || isReceiver) {
		return notification;
	}

	const copy = copyOf(notification);
	if (copy.title) {
		copy.title = titleWithoutQuote(copy.title);
	}
	if (copy.message) {
		copy.message = null;
	}
	return copy;
}

/** Whether a read answers only what the reader received, so that nothing in it needs to be left out. */
export function isLimitedToReader(where: NotificationFind['where'], readerEmployeeId?: ID): boolean {
	const clauses = [where].flat();
	return !!readerEmployeeId && clauses.every((clause) => clause?.receiverEmployeeId === readerEmployeeId);
}

/** Another record than the quoting one. A name the platform does not know may match it in a database that ignores case. */
function isOtherKnownEntity(entity: unknown): boolean {
	const known: unknown[] = Object.values(BaseEntityEnum);
	return entity !== QUOTING_ENTITY && known.includes(entity);
}

/** The receivers a condition lists, as TypeORM's `In` or as MikroORM's `$in`. */
function listedReceivers(receiver: unknown): unknown {
	const isListOperator = receiver instanceof FindOperator && receiver.type === 'in';
	if (isListOperator) {
		return receiver.value;
	}
	return receiver?.['$in'];
}

/** Whether a condition on the receiver leaves room for the reader. */
function mayBeReceivedBy(readerEmployeeId: ID, receiver: unknown): boolean {
	if (receiver === undefined || receiver === readerEmployeeId) {
		return true;
	}
	const listed = listedReceivers(receiver);
	return Array.isArray(listed) && listed.includes(readerEmployeeId);
}

/** A condition on the text falls into two halves: the reader's own notifications, and those that quote nobody. */
function readablePartsOf(clause: NotificationWhere, readerEmployeeId?: ID): NotificationWhere[] {
	if (!namesText(clause)) {
		return [clause];
	}

	const { entity, receiverEmployeeId } = clause;
	const halves: NotificationWhere[] = [];

	if (readerEmployeeId && mayBeReceivedBy(readerEmployeeId, receiverEmployeeId)) {
		halves.push({ ...clause, receiverEmployeeId: readerEmployeeId });
	}
	if (entity === undefined) {
		halves.push({ ...clause, entity: Not(QUOTING_ENTITY) });
	} else if (isOtherKnownEntity(entity)) {
		halves.push(clause);
	}
	return halves;
}

/**
 * The condition of a read, with the text matched only where the reader may read it. Otherwise a filter on the exact
 * title would confirm a guess ("Anna sent you a message: ok") that the answer no longer shows.
 */
export function whereWithReadableText(
	where: NotificationWhere | NotificationWhere[] | undefined,
	readerEmployeeId?: ID
): NotificationWhere | NotificationWhere[] | undefined {
	const clauses = [where].flat();
	const givesNothingAway = !clauses.some(namesText) || isLimitedToReader(where, readerEmployeeId);
	if (givesNothingAway) {
		return where;
	}

	const readable = clauses.flatMap((clause) => readablePartsOf(clause, readerEmployeeId));
	if (readable.length === 0) {
		const matchesNothing: NotificationWhere = { id: In([]) };
		return matchesNothing;
	}
	return readable;
}

/** The order of a list, without the text: the place of a notice among known titles would give its quote away. */
function orderWithoutText(order: unknown): unknown {
	if (!isObject(order)) {
		return order;
	}
	const rest = Object.entries(order)
		.filter(([name]) => isAboutSomethingElse(name))
		.map(([name, value]) => [name, orderWithoutText(value)])
		.filter(([, value]) => value !== undefined);
	if (rest.length === 0) {
		return undefined;
	}
	return Object.fromEntries(rest);
}

/** The read of a caller, with nothing in it that gives the quote of a private message to others away. */
export function findWithReadableText<F extends NotificationFind>(find: F, readerEmployeeId?: ID): F {
	const { where, order } = find;
	const select = parseFindOptionsSelect(find.select);
	if (isLimitedToReader(where, readerEmployeeId)) {
		return find;
	}

	const readable = { ...find, where: whereWithReadableText(where, readerEmployeeId) };
	if (namesText(order)) {
		readable.order = orderWithoutText(order) as F['order'];
	}
	// The id says which row of `forWholeRows` holds the text of a selected one.
	if (namesText(select)) {
		readable.select = { ...select, id: true };
	}
	return readable;
}

/** Whether a read answers a selection of columns with the text among them. */
export function selectsText(find: NotificationFind | undefined): boolean {
	return namesText(parseFindOptionsSelect(find?.select));
}

/** The same read for whole rows. A selection does not say whose text it answers: MikroORM never selects `receiverEmployeeId`. */
export function forWholeRows<F extends NotificationFind>(find: F): F {
	const { select: _select, relations: _relations, ...whole } = find;
	return whole as F;
}

/** The selected rows, with the text of the whole ones, which hold only what the reader may read. */
export function withTextFrom<T extends Partial<EmployeeNotification>>(
	selected: T[],
	whole: Partial<EmployeeNotification>[]
): T[] {
	const wholeById = new Map(whole.map((row) => [row.id, row]));
	return selected.map((row) => {
		const copy = copyOf(row);
		for (const column of TEXT_COLUMNS) {
			if (copy[column] !== undefined) {
				copy[column] = wholeById.get(copy.id)?.[column];
			}
		}
		return copy;
	});
}

/** The row without the id that `findWithReadableText` added to the selection. MikroORM answers the id with any selection. */
export function withoutAddedId<T extends Partial<EmployeeNotification>>(row: T, find: NotificationFind): T {
	const select = parseFindOptionsSelect<EmployeeNotification>(find.select);
	const isAskedFor = select.id !== undefined && select.id !== false;
	if (isAskedFor) {
		return row;
	}
	const copy = copyOf(row);
	delete copy.id;
	return copy;
}
