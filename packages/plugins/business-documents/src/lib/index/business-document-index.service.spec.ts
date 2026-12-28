import { randomUUID } from 'node:crypto';
import { LockMode } from '@mikro-orm/core';
import { HttpException } from '@nestjs/common';
import { BusinessDocumentState, IBusinessDocumentSnapshot, IDocumentRef } from '@gauzy/contracts';
import { ACME_ORDER, AcmeOrders, orderLine } from '../testing/acme-orders';
import {
	DATABASE_TIMEOUT,
	IEngineDatabase,
	MEMBER,
	ORGANIZATION_ID,
	ORMS,
	OTHER_ORGANIZATION_ID,
	OTHER_TENANT_ID,
	OTHER_USER_ID,
	OrmName,
	Row,
	SISTER_ORGANIZATION_ID,
	TENANT_ADMIN,
	TENANT_ID,
	USER_ID,
	openEngineDatabase
} from '../testing/engine-database';

/** The status and the code an API client gets for a refused call. */
async function refusalOf(call: Promise<unknown>): Promise<{ status: number; code?: string }> {
	try {
		await call;
	} catch (error) {
		if (error instanceof HttpException) {
			const { code } = error.getResponse() as { code?: string };
			return { status: error.getStatus(), ...(code ? { code } : {}) };
		}
		throw error;
	}
	throw new Error('The call was not refused.');
}

const NOT_FOUND = { status: 404 };
const STALE = { status: 409, code: 'DOCUMENT_VERSION_STALE' };

describe('BusinessDocumentIndexService', () => {
	const orders = new AcmeOrders();
	const registration = orders.registration();
	let database: IEngineDatabase;

	beforeAll(async () => {
		database = await openEngineDatabase();
		database.registry.register(registration);
	}, DATABASE_TIMEOUT);

	afterAll(() => database?.close());

	beforeEach(() => database.signIn(MEMBER));

	function newOrder(): IDocumentRef {
		return { type: ACME_ORDER, id: randomUUID(), organizationId: ORGANIZATION_ID };
	}

	describe.each(ORMS)('on %s', (orm: OrmName) => {
		const track = (ref: IDocumentRef) => database.transaction(orm, (manager) => database.index.track(manager, ref));

		const entriesOf = (ref: IDocumentRef): Promise<Row[]> =>
			database.rows('business_document', { sourceId: ref.id });

		async function linesOf(ref: IDocumentRef): Promise<Row[]> {
			const [entry] = await entriesOf(ref);
			const lines = await database.rows('business_document_line', { documentId: entry['id'] });
			return lines.sort((first, second) => Number(first['lineNo']) - Number(second['lineNo']));
		}

		it('indexes a draft with what its owner reports', async () => {
			const ref = newOrder();
			const party = { type: 'CONTACT', id: randomUUID() };
			const line = orderLine({ itemId: randomUUID(), unitCode: 'PCE', isWholeUnit: true });
			orders.save(ref, {
				ownerStatus: 'NEW',
				title: 'Office chairs',
				party,
				postingDate: '2026-11-05',
				currency: 'EUR' as IBusinessDocumentSnapshot['currency'],
				rate: '1.0825',
				netAmount: '102',
				taxAmount: '19.38',
				grandTotal: '121.380000',
				lines: [line]
			});

			const tracked = await track(ref);

			const [entry, ...others] = await entriesOf(ref);
			expect(others).toEqual([]);
			expect(entry).toMatchObject({
				id: tracked.id,
				tenantId: TENANT_ID,
				organizationId: ORGANIZATION_ID,
				type: ACME_ORDER,
				state: 'DRAFT',
				ownerStatus: 'NEW',
				version: 1,
				rootId: tracked.id,
				amendmentNo: 0,
				number: null,
				title: 'Office chairs',
				partyType: 'CONTACT',
				partyId: party.id,
				documentDate: '2026-11-02',
				postingDate: '2026-11-05',
				currency: 'EUR',
				rate: 1.0825,
				grandTotal: 121.38,
				createdByUserId: USER_ID,
				isActive: 1,
				isOnHold: 0
			});
			expect(entry['createdAt']).toBeTruthy();
			const [storedLine] = await linesOf(ref);
			expect(storedLine).toMatchObject({
				tenantId: TENANT_ID,
				organizationId: ORGANIZATION_ID,
				sourceLineId: line.sourceLineId,
				itemId: line.itemId,
				description: 'Office chair',
				quantity: 4,
				unitCode: 'PCE',
				isWholeUnit: 1,
				unitPrice: 25.5,
				state: 'OPEN'
			});
			expect(tracked).toMatchObject({ state: 'DRAFT', grandTotal: '121.38', organizationId: ORGANIZATION_ID });
			expect(tracked.lines).toEqual([expect.objectContaining({ id: storedLine['id'], unitPrice: '25.5' })]);
		});

		it('keeps one entry per document, updated in place with its lines', async () => {
			const ref = newOrder();
			const [kept, changed, dropped] = [1, 2, 3].map((lineNo) => orderLine({ lineNo }));
			orders.save(ref, { title: 'First', netAmount: '306', lines: [kept, changed, dropped] });
			const first = await track(ref);
			const [keptRow, changedRow] = await linesOf(ref);
			await database.insert('business_document_line_rollup', {
				tenantId: TENANT_ID,
				organizationId: ORGANIZATION_ID,
				lineId: changedRow['id'],
				rollUp: 'DELIVERED',
				quantity: 2
			});

			const added = orderLine({ lineNo: 3, description: 'Desk' });
			const moreOfChanged = { ...changed, quantity: '6', description: undefined };
			orders.save(ref, { version: 2, title: undefined, netAmount: '357', lines: [added, moreOfChanged, kept] });
			const second = await track(ref);

			expect(second.id).toBe(first.id);
			const entries = await entriesOf(ref);
			expect(entries).toEqual([
				expect.objectContaining({ id: first.id, version: 2, title: null, netAmount: 357 })
			]);
			const lines = await linesOf(ref);
			expect(lines).toEqual([
				keptRow,
				expect.objectContaining({ id: changedRow['id'], quantity: 6, description: null }),
				expect.objectContaining({ sourceLineId: added.sourceLineId, description: 'Desk' })
			]);
			expect(second.lines?.map((line) => line.id)).toEqual(lines.map((line) => line['id']));
			// The line that changed is the same line, so what was delivered of it stays.
			expect(await database.rows('business_document_line_rollup', { lineId: changedRow['id'] })).toHaveLength(1);
		});

		it('names who changed an entry and its lines, and who added them', async () => {
			const ref = newOrder();
			const line = orderLine();
			orders.save(ref, { lines: [line] });
			await track(ref);
			expect(await entriesOf(ref)).toEqual([
				expect.objectContaining({ createdByUserId: USER_ID, updatedByUserId: null })
			]);

			database.signIn({ ...MEMBER, id: OTHER_USER_ID });
			orders.save(ref, { version: 2, lines: [{ ...line, quantity: '5' }] });
			await track(ref);

			const changed = expect.objectContaining({ createdByUserId: USER_ID, updatedByUserId: OTHER_USER_ID });
			expect(await entriesOf(ref)).toEqual([changed]);
			expect(await linesOf(ref)).toEqual([changed]);
		});

		it('leaves what the engine decides about a document as it is', async () => {
			const ref = newOrder();
			orders.save(ref, { lines: [orderLine()] });
			await track(ref);
			await database.dataSource.query(
				`UPDATE "business_document" SET "state" = 'CONFIRMED', "isOnHold" = 1, "holdReason" = 'Credit', "progress" = '{"DELIVERED":"50"}' WHERE "sourceId" = ?`,
				[ref.id]
			);
			const [line] = await linesOf(ref);
			await database.dataSource.query(`UPDATE "business_document_line" SET "state" = 'CLOSED' WHERE "id" = ?`, [
				line['id']
			]);

			const [ownLine] = orders.save(ref).lines;
			orders.save(ref, { version: 2, ownerStatus: 'NEW', lines: [{ ...ownLine, quantity: '9' }] });
			const tracked = await track(ref);

			expect(tracked).toMatchObject({
				state: BusinessDocumentState.CONFIRMED,
				isOnHold: true,
				holdReason: 'Credit',
				progress: { DELIVERED: '50' }
			});
			expect(await entriesOf(ref)).toEqual([
				expect.objectContaining({ state: 'CONFIRMED', isOnHold: 1, holdReason: 'Credit', version: 2 })
			]);
			expect(await linesOf(ref)).toEqual([expect.objectContaining({ state: 'CLOSED', quantity: 9 })]);
		});

		it('refuses a version older than the one it holds with 409, and takes the same version again', async () => {
			const ref = newOrder();
			orders.save(ref, { version: 3, title: 'Newest' });
			await track(ref);

			orders.save(ref, { version: 2, title: 'Older' });
			expect(await refusalOf(track(ref))).toEqual(STALE);
			expect(await entriesOf(ref)).toEqual([expect.objectContaining({ version: 3, title: 'Newest' })]);

			// A draft saved again without a new version.
			orders.save(ref, { version: 3, title: 'Newest, corrected' });
			await track(ref);
			expect(await entriesOf(ref)).toEqual([expect.objectContaining({ version: 3, title: 'Newest, corrected' })]);
		});

		it('refuses a version that was replaced while it was read', async () => {
			const ref = newOrder();
			const older = orders.save(ref, { version: 1 });
			await track(ref);
			const readOrder = jest.spyOn(registration.adapter, 'snapshot').mockImplementation(async (manager) => {
				await database.index.trackSnapshot(manager as never, { ...older, version: 3 });
				return { ...older, version: 2 };
			});

			const refusal = await refusalOf(track(ref));
			readOrder.mockRestore();

			expect(refusal).toEqual(STALE);
			expect(await entriesOf(ref)).toEqual([expect.objectContaining({ version: 1 })]);
		});

		it("answers 404 for another organization's document, and leaves its entry alone", async () => {
			database.signIn(TENANT_ADMIN);
			const ref = newOrder();
			orders.save(ref, { title: 'Ours' });
			await track(ref);
			const foreign = { ...ref, organizationId: OTHER_ORGANIZATION_ID };

			orders.save(ref, { ref: foreign, title: 'Theirs' });
			expect(await refusalOf(track(foreign))).toEqual(NOT_FOUND);
			await database.transaction(orm, async (manager) => {
				expect(await refusalOf(database.index.trackSnapshot(manager, orders.save(ref)))).toEqual(NOT_FOUND);
				expect(await refusalOf(database.index.get(manager, foreign))).toEqual(NOT_FOUND);
				expect(await refusalOf(database.index.getForAction(manager, foreign, 1))).toEqual(NOT_FOUND);
			});

			expect(await entriesOf(ref)).toEqual([
				expect.objectContaining({ organizationId: ORGANIZATION_ID, title: 'Ours' })
			]);
		});

		it('keeps everybody but a tenant admin inside the organization they are signed in to', async () => {
			const elsewhere = { ...newOrder(), organizationId: SISTER_ORGANIZATION_ID };
			const snapshot = orders.save(elsewhere, { title: 'Theirs' });
			database.signIn(TENANT_ADMIN);
			await track(elsewhere);

			database.signIn(MEMBER);
			expect(await refusalOf(track(elsewhere))).toEqual(NOT_FOUND);
			await database.transaction(orm, async (manager) => {
				const renamed = { ...snapshot, title: 'Ours' };
				expect(await refusalOf(database.index.trackSnapshot(manager, renamed))).toEqual(NOT_FOUND);
				expect(await refusalOf(database.index.get(manager, elsewhere))).toEqual(NOT_FOUND);
				expect(await refusalOf(database.index.getForAction(manager, elsewhere, 1))).toEqual(NOT_FOUND);
			});

			expect(await entriesOf(elsewhere)).toEqual([expect.objectContaining({ title: 'Theirs' })]);
		});

		it('indexes no document in an organization of another tenant, not even for a tenant admin', async () => {
			database.signIn(TENANT_ADMIN);
			const foreign = { ...newOrder(), organizationId: OTHER_ORGANIZATION_ID };
			const snapshot = orders.save(foreign);

			expect(await refusalOf(track(foreign))).toEqual(NOT_FOUND);
			await database.transaction(orm, async (manager) => {
				expect(await refusalOf(database.index.trackSnapshot(manager, snapshot))).toEqual(NOT_FOUND);
			});

			expect(await entriesOf(foreign)).toEqual([]);
		});

		it('indexes nothing when the owner answers with a document of another organization or tenant', async () => {
			const ofAnotherOrganization = newOrder();
			orders.save({ ...ofAnotherOrganization, organizationId: OTHER_ORGANIZATION_ID });
			expect(await refusalOf(track(ofAnotherOrganization))).toEqual(NOT_FOUND);

			const ofAnotherTenant = newOrder();
			orders.save({ ...ofAnotherTenant, tenantId: OTHER_TENANT_ID });
			expect(await refusalOf(track(ofAnotherTenant))).toEqual(NOT_FOUND);

			expect(await entriesOf(ofAnotherOrganization)).toEqual([]);
			expect(await entriesOf(ofAnotherTenant)).toEqual([]);
		});

		it("never reaches another tenant's entry", async () => {
			const ref = newOrder();
			orders.save(ref);
			await track(ref);

			database.signIn({ ...TENANT_ADMIN, tenantId: OTHER_TENANT_ID });
			await database.transaction(orm, async (manager) => {
				expect(await refusalOf(database.index.get(manager, ref))).toEqual(NOT_FOUND);
				expect(await refusalOf(database.index.get(manager, { ...ref, tenantId: TENANT_ID }))).toEqual(
					NOT_FOUND
				);
				expect(await refusalOf(database.index.getForAction(manager, ref, 1))).toEqual(NOT_FOUND);
			});
		});

		it('works outside a request for the tenant the reference names, and refuses a reference without one', async () => {
			database.signIn(null);
			const ref = newOrder();
			orders.save(ref);
			expect(await refusalOf(track(ref))).toEqual(NOT_FOUND);

			await track({ ...ref, tenantId: TENANT_ID });

			expect(await entriesOf(ref)).toEqual([
				expect.objectContaining({ tenantId: TENANT_ID, createdByUserId: null })
			]);
		});

		it('names the tenant to the owner it reads the document from', async () => {
			const ref = newOrder();
			orders.save(ref);
			const readOrder = jest.spyOn(registration.adapter, 'snapshot');
			await track(ref);
			const [[, asked]] = readOrder.mock.calls;
			readOrder.mockRestore();

			expect(asked).toEqual({ ...ref, tenantId: TENANT_ID });
		});

		it('answers 404 for a type no loaded feature owns', async () => {
			const ref = { ...newOrder(), type: 'acme_unknown' };

			expect(await refusalOf(track(ref))).toEqual(NOT_FOUND);
		});

		it('starts an entry in the state its type declares for the owner status', async () => {
			const ref = newOrder();
			orders.save(ref, { ownerStatus: 'PLACED' });

			expect((await track(ref)).state).toBe(BusinessDocumentState.CONFIRMED);
		});

		it('stores no number for an owner that reports an empty one, for as many drafts as there are', async () => {
			const [first, second] = [newOrder(), newOrder()];
			for (const ref of [first, second]) {
				orders.save(ref, { number: '' });
				await track(ref);
			}

			expect(await entriesOf(second)).toEqual([expect.objectContaining({ number: null })]);
		});

		it('keeps a number the engine allocated when the owner has no field for it', async () => {
			const ref = newOrder();
			orders.save(ref);
			await track(ref);
			await database.dataSource.query(
				`UPDATE "business_document" SET "number" = ?, "seriesId" = ? WHERE "sourceId" = ?`,
				[`SO-${ref.id}`, randomUUID(), ref.id]
			);

			await track(ref);
			expect(await entriesOf(ref)).toEqual([expect.objectContaining({ number: `SO-${ref.id}` })]);
		});

		it('shortens a title and a description the index has no room for', async () => {
			const ref = newOrder();
			orders.save(ref, { title: 'T'.repeat(300), lines: [orderLine({ description: 'D'.repeat(600) })] });

			await track(ref);

			const [entry] = await entriesOf(ref);
			const [line] = await linesOf(ref);
			expect(entry['title']).toBe('T'.repeat(255));
			expect(line['description']).toBe('D'.repeat(512));
		});

		it('indexes a document of more lines than one statement inserts', async () => {
			const ref = newOrder();
			const lines = Array.from({ length: 1001 }, (_unused, index) => orderLine({ lineNo: index + 1 }));
			orders.save(ref, { lines });

			const tracked = await track(ref);

			expect(tracked.lines).toHaveLength(1001);
			expect(await linesOf(ref)).toHaveLength(1001);
		});

		it('brings a retired entry back when its document is tracked again', async () => {
			const ref = newOrder();
			orders.save(ref, { lines: [orderLine()] });
			const { id } = await track(ref);
			for (const table of ['business_document', 'business_document_line']) {
				await database.dataSource.query(`UPDATE "${table}" SET "deletedAt" = '2026-11-03 10:00:00.000'`);
			}
			await database.transaction(orm, async (manager) => {
				expect(await refusalOf(database.index.get(manager, ref))).toEqual(NOT_FOUND);
				expect(await refusalOf(database.index.getForAction(manager, ref, 1))).toEqual(NOT_FOUND);
			});

			expect((await track(ref)).id).toBe(id);
			expect(await entriesOf(ref)).toEqual([expect.objectContaining({ id, deletedAt: null })]);
			expect(await linesOf(ref)).toEqual([expect.objectContaining({ deletedAt: null })]);
		});

		it("is part of the caller's transaction", async () => {
			const ref = newOrder();
			orders.save(ref, { lines: [orderLine()] });
			const save = database.transaction(orm, async (manager) => {
				await database.index.track(manager, ref);
				throw new Error('The order was not saved.');
			});

			await expect(save).rejects.toThrow('The order was not saved.');
			expect(await entriesOf(ref)).toEqual([]);
		});

		it('hands an action the entry of the version it acts on, and refuses another version with 409', async () => {
			const ref = newOrder();
			orders.save(ref, { version: 4 });
			const { id } = await track(ref);

			await database.transaction(orm, async (manager) => {
				const entry = await database.index.getForAction(manager, ref, 4);
				expect(entry).toMatchObject({ id, version: 4, organizationId: ORGANIZATION_ID, tenantId: TENANT_ID });
				expect(await refusalOf(database.index.getForAction(manager, ref, 3))).toEqual(STALE);
				expect(await refusalOf(database.index.getForAction(manager, ref, 5))).toEqual(STALE);
				expect(await database.index.get(manager, ref)).toMatchObject({ id, version: 4 });
			});
		});
	});

	/** SQLite has no row locks, so what the other databases are asked for is read off the statement's options. */
	describe('the entry an action is about to change', () => {
		it.each([
			['postgres', { mode: 'pessimistic_write' }],
			['mysql', { mode: 'pessimistic_write' }],
			['better-sqlite3', undefined]
		])('is asked for with its row lock by TypeORM on %s', async (type, lock) => {
			const findOne = jest.fn().mockResolvedValue(null);
			const manager = { dataSource: { options: { type } }, findOne };

			await refusalOf(database.index.getForAction(manager as never, newOrder(), 1));

			expect(findOne.mock.calls[0][1].lock).toEqual(lock);
		});

		it('is asked for with its row lock by MikroORM', async () => {
			await database.transaction('MikroORM', async (manager) => {
				const findOne = jest.spyOn(manager, 'findOne');
				await refusalOf(database.index.getForAction(manager, newOrder(), 1));

				expect(findOne.mock.calls[0][2]).toMatchObject({ lockMode: LockMode.PESSIMISTIC_WRITE });
			});
		});
	});
});
