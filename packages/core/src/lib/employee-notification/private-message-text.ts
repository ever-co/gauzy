import { FindOptionsWhere, In, Not } from 'typeorm';
import { BaseEntityEnum, ID } from '@gauzy/contracts';
import { LegacyFindManyOptions, LegacyFindOneOptions } from '../core/utils';
import { EmployeeNotification } from './employee-notification.entity';

type NotificationWhere = FindOptionsWhere<EmployeeNotification>;
type NotificationFind = LegacyFindOneOptions<EmployeeNotification> | LegacyFindManyOptions<EmployeeNotification>;

/** The notices whose title quotes what one person wrote to others: "Anna sent you a message: see you at 9". */
const QUOTING_ENTITY = BaseEntityEnum.ChatMessage;

/** What stands between the sender and the quote. A name may hold it too, so a cut at the first one never leaves a quote. */
const QUOTE_SEPARATOR = ': ';

/** The columns that hold the quote. */
const TEXT_COLUMNS = ['title', 'message'] as const;

function namesText(columns: object | undefined): boolean {
	const named = Array.isArray(columns) ? columns : Object.keys(columns ?? {}).filter((column) => !!columns[column]);
	return TEXT_COLUMNS.some((column) => named.includes(column));
}

function titleWithoutQuote(title: string | null | undefined): string | null | undefined {
	return title?.split(QUOTE_SEPARATOR, 1)[0] ?? title;
}

/**
 * The notification as `readerEmployeeId` may read it: the quote of a private message only when they received it.
 *
 * It answers a copy, because the row read may be the one an ORM writes back.
 */
export function withoutQuoteOfOthers<T extends Partial<EmployeeNotification>>(
	notification: T,
	readerEmployeeId?: ID
): T {
	const isQuoting = notification?.entity === QUOTING_ENTITY;
	const isReceiver = !!readerEmployeeId && notification?.receiverEmployeeId === readerEmployeeId;
	if (!isQuoting || isReceiver) {
		return notification;
	}

	const copy: T = Object.assign(Object.create(Object.getPrototypeOf(notification)), notification);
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
	const clauses = Array.isArray(where) ? where : [where];
	return !!readerEmployeeId && clauses.every((clause) => clause?.receiverEmployeeId === readerEmployeeId);
}

/** Another record than the quoting one. A name the platform does not know may match it in a database that ignores case. */
function isOtherKnownEntity(entity: unknown): boolean {
	const known: unknown[] = Object.values(BaseEntityEnum);
	return entity !== QUOTING_ENTITY && known.includes(entity);
}

/** The two halves of a condition on the text: the reader's own notifications, and those that quote nobody. */
function readableHalvesOf(clause: NotificationWhere, readerEmployeeId?: ID): NotificationWhere[] {
	const { entity, receiverEmployeeId } = clause;
	const halves: NotificationWhere[] = [];

	const mayBeOwn = receiverEmployeeId === undefined || receiverEmployeeId === readerEmployeeId;
	if (readerEmployeeId && mayBeOwn) {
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
	const clauses = Array.isArray(where) ? where : [where];
	const givesNothingAway = !clauses.some(namesText) || isLimitedToReader(where, readerEmployeeId);
	if (givesNothingAway) {
		return where;
	}

	const readable = clauses.flatMap((clause) =>
		namesText(clause) ? readableHalvesOf(clause, readerEmployeeId) : [clause]
	);
	const matchesNothing: NotificationWhere = { id: In([]) };
	return readable.length > 0 ? readable : matchesNothing;
}

/** The order of a list, without the text: the place of a notice among known titles would give its quote away. */
function orderWithoutText(order: NotificationFind['order']): NotificationFind['order'] {
	const rest = Object.entries(order).filter(([column]) => !(TEXT_COLUMNS as readonly string[]).includes(column));
	return rest.length > 0 ? Object.fromEntries(rest) : undefined;
}

/** The read of a caller, with nothing in it that gives the quote of a private message to others away. */
export function findWithReadableText<F extends NotificationFind>(find: F, readerEmployeeId?: ID): F {
	const { where, order, select } = find;
	if (isLimitedToReader(where, readerEmployeeId)) {
		return find;
	}

	const readable = { ...find, where: whereWithReadableText(where, readerEmployeeId) };
	if (namesText(order)) {
		readable.order = orderWithoutText(order);
	}
	// Whole rows, because on MikroORM a selection of columns never answers `receiverEmployeeId`, which tells whose text it is.
	if (namesText(select)) {
		delete readable.select;
	}
	return readable;
}
