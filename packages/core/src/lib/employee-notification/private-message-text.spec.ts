import { And, Equal, In, Not } from 'typeorm';
import { BaseEntityEnum } from '@gauzy/contracts';
import { EmployeeNotification } from './employee-notification.entity';
import { findWithReadableText, whereWithReadableText, withoutQuoteOfOthers } from './private-message-text';

const ADMIN = 'employee-admin';
const BEN = 'employee-ben';
const GUESS = 'Anna Reed sent you a message: ok';
const NOT_PRIVATE = Not(BaseEntityEnum.ChatMessage);

describe('the text of a private message in a notice', () => {
	it('changes a copy, never the row an ORM may write back', () => {
		const row = Object.assign(new EmployeeNotification(), {
			entity: BaseEntityEnum.ChatMessage,
			receiverEmployeeId: BEN,
			title: GUESS
		});

		const read = withoutQuoteOfOthers(row, ADMIN);

		expect(read).toBeInstanceOf(EmployeeNotification);
		expect(read.title).toBe('Anna Reed sent you a message');
		expect(row.title).toBe(GUESS);
	});

	it('leaves the text out where the name of a person or a group holds the separator too', () => {
		const titleFor = (title: string) =>
			withoutQuoteOfOthers({ entity: BaseEntityEnum.ChatMessage, receiverEmployeeId: BEN, title }, ADMIN).title;

		expect(titleFor('Reed: Anna sent you a message: secret')).not.toContain('secret');
		expect(titleFor('Anna wrote in your group Q1: launch: secret')).not.toContain('secret');
	});

	it('leaves the text out for a caller with no employee, of a notice with no receiver too', () => {
		const orphan = { entity: BaseEntityEnum.ChatMessage, title: GUESS };
		expect(withoutQuoteOfOthers(orphan, undefined).title).toBe('Anna Reed sent you a message');
	});

	it('does not match a guess through a record name a database compares without case', () => {
		const lowerCased = BaseEntityEnum.ChatMessage.toLowerCase() as BaseEntityEnum;
		const where = whereWithReadableText({ title: GUESS, entity: lowerCased }, ADMIN);
		expect(where).toEqual([
			{ title: GUESS, entity: And(Equal(lowerCased), NOT_PRIVATE) },
			{ title: GUESS, entity: lowerCased, receiverEmployeeId: ADMIN }
		]);
	});

	it.each<[string, object]>([
		['an alias', { 'e0.title': GUESS }],
		['a cast', { 'title::text': GUESS }],
		['another case', { 'e0.TITLE': GUESS }],
		['an operator within an operator', { $or: [{ $and: [{ message: GUESS }] }] }],
		['a relation', { organization: { 'e0.title': GUESS } }]
	])('matches only what the reader may read when the title is named through %s', (_form, condition) => {
		expect(whereWithReadableText(condition, ADMIN)).toEqual([
			{ ...condition, entity: NOT_PRIVATE },
			{ ...condition, receiverEmployeeId: ADMIN }
		]);
	});

	it('keeps what the caller states of the receiver, next to the reader', () => {
		const receivers = In([BEN, ADMIN]);
		const [, own] = whereWithReadableText({ title: GUESS, receiverEmployeeId: receivers }, ADMIN) as object[];
		expect(own).toEqual({ title: GUESS, receiverEmployeeId: And(receivers, Equal(ADMIN)) });
	});

	it('states the reader in a group where the receiver is given as MikroORM alone reads it', () => {
		const stated = { title: GUESS, receiverEmployeeId: { $in: [BEN, ADMIN] }, $and: [{ isRead: false }] };
		const [, own] = whereWithReadableText(stated as object, ADMIN) as object[];
		expect(own).toEqual({ ...stated, $and: [{ isRead: false }, { receiverEmployeeId: ADMIN }] });
	});

	it('takes a row for a private message when it was read without its record', () => {
		expect(withoutQuoteOfOthers({ title: GUESS }, ADMIN).title).toBe('Anna Reed sent you a message');
	});

	it('leaves a condition without the text, and a read of the own notices, as they are', () => {
		const unread = { isRead: false };
		const ownTitle = { title: GUESS, receiverEmployeeId: ADMIN };
		const own = { where: ownTitle, order: { title: 'ASC' as const }, select: { title: true } };

		expect(whereWithReadableText(unread, ADMIN)).toBe(unread);
		expect(whereWithReadableText(ownTitle, ADMIN)).toBe(ownTitle);
		expect(findWithReadableText(own, ADMIN)).toBe(own);
	});

	it.each<[string, object]>([
		['an empty direction', { title: '', createdAt: 'DESC' }],
		['an alias', { 'e0.title': 'ASC', createdAt: 'DESC' }],
		['a relation', { tenant: { 'e0.title': 'ASC' }, createdAt: 'DESC' }]
	])('takes the title out of the order when it is named through %s', (_form, order) => {
		expect(findWithReadableText({ where: {}, order }, ADMIN).order).toEqual({ createdAt: 'DESC' });
	});

	it('keeps the other columns of the order', () => {
		const { order } = findWithReadableText({ where: {}, order: { title: 'ASC', createdAt: 'DESC' } }, ADMIN);
		expect(order).toEqual({ createdAt: 'DESC' });
	});
});
