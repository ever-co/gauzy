import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import {
	BusinessDocumentState,
	DocumentAction,
	DocumentActorKind,
	IDocumentActor,
	IDocumentHistoryEntry,
	IDocumentRef
} from '@gauzy/contracts';
import { ACME_ORDER, AcmeOrders } from '../testing/acme-orders';
import {
	DATABASE_TIMEOUT,
	EMPLOYEE_ID,
	IEngineDatabase,
	MEMBER,
	ORGANIZATION_ID,
	ORMS,
	OTHER_ORGANIZATION_ID,
	OrmName,
	Row,
	SISTER_ORGANIZATION_ID,
	TENANT_ADMIN,
	TENANT_ID,
	USER_ID,
	openEngineDatabase
} from '../testing/engine-database';
import type { IDocumentActionRecord } from './document-history.types';

const BY_USER: IDocumentActor = { kind: DocumentActorKind.USER, userId: USER_ID };
const BY_AGENT: IDocumentActor = { kind: DocumentActorKind.AGENT, userId: USER_ID };
const BY_SYSTEM: IDocumentActor = { kind: DocumentActorKind.SYSTEM };

const DRAFT = { state: BusinessDocumentState.DRAFT, version: 1 };
const CONFIRMED = { state: BusinessDocumentState.CONFIRMED, version: 2 };

describe('the history of a document', () => {
	const orders = new AcmeOrders();
	let database: IEngineDatabase;

	beforeAll(async () => {
		database = await openEngineDatabase();
		database.registry.register(orders.registration());
	}, DATABASE_TIMEOUT);

	afterAll(() => database?.close());

	beforeEach(() => database.signIn({ ...MEMBER, employeeId: EMPLOYEE_ID }));

	afterEach(() => jest.useRealTimers());

	/** Sets the clock and leaves the timers the database drivers wait on alone. */
	function setClock(at: string): void {
		jest.useFakeTimers({
			now: new Date(at),
			doNotFake: [
				'setTimeout',
				'clearTimeout',
				'setInterval',
				'clearInterval',
				'setImmediate',
				'clearImmediate',
				'nextTick',
				'queueMicrotask'
			]
		});
	}

	describe.each(ORMS)('on %s', (orm: OrmName) => {
		async function newOrder(): Promise<IDocumentRef> {
			const ref: IDocumentRef = { type: ACME_ORDER, id: randomUUID(), organizationId: ORGANIZATION_ID };
			orders.save(ref);
			await database.transaction(orm, (manager) => database.index.track(manager, ref));
			return ref;
		}

		const record = (action: IDocumentActionRecord) =>
			database.transaction(orm, (manager) => database.writer.record(manager, action));

		const historyOf = (ref: IDocumentRef) =>
			database.transaction(orm, (manager) => database.reader.read(manager, ref));

		const activityOf = (ref: IDocumentRef): Promise<Row[]> => database.rows('activity_log', { entityId: ref.id });

		it('is one activity row per action, with who acted, what changed and why', async () => {
			const ref = await newOrder();
			const changeSetId = randomUUID();
			await record({
				ref,
				action: DocumentAction.CONFIRM,
				actor: BY_USER,
				before: DRAFT,
				after: CONFIRMED,
				reason: 'The customer signed.',
				changeSetId,
				details: { number: 'SO-2026-00001' }
			});

			const rows = await activityOf(ref);
			expect(rows).toHaveLength(1);
			const [row] = rows;
			expect(row).toMatchObject({
				tenantId: TENANT_ID,
				organizationId: ORGANIZATION_ID,
				entity: `document.${ACME_ORDER}`,
				action: 'Updated',
				actorType: 1,
				employeeId: EMPLOYEE_ID,
				createdByUserId: USER_ID,
				isActive: 1
			});
			expect(JSON.parse(String(row['updatedFields']))).toEqual(['state', 'version']);
			expect(JSON.parse(String(row['previousValues']))).toEqual([{ state: 'DRAFT' }, { version: 1 }]);
			expect(JSON.parse(String(row['updatedValues']))).toEqual([{ state: 'CONFIRMED' }, { version: 2 }]);
			expect(JSON.parse(String(row['data']))).toEqual({
				action: 'CONFIRM',
				before: DRAFT,
				after: CONFIRMED,
				reason: 'The customer signed.',
				changeSetId,
				details: { number: 'SO-2026-00001' },
				userId: USER_ID
			});
		});

		it('marks what an agent and the platform did, and names no employee for either', async () => {
			const ref = await newOrder();
			await record({ ref, action: DocumentAction.CONFIRM, actor: BY_AGENT, before: DRAFT, after: CONFIRMED });
			await record({ ref, action: DocumentAction.HOLD, actor: BY_SYSTEM, before: CONFIRMED, after: CONFIRMED });

			const rows = await activityOf(ref);
			const [ofAgent, ofPlatform] = ['CONFIRM', 'HOLD'].map((action) =>
				rows.find((row) => JSON.parse(String(row['data'])).action === action)
			);
			expect(ofAgent).toMatchObject({ actorType: 2, employeeId: null });
			expect(JSON.parse(String(ofAgent?.['data'])).userId).toBe(USER_ID);
			expect(ofPlatform).toMatchObject({ actorType: 0, employeeId: null, updatedFields: '[]' });
			expect(JSON.parse(String(ofPlatform?.['data']))).not.toHaveProperty('userId');

			const actors = (await historyOf(ref)).map((entry) => entry.actor);
			expect(actors).toEqual([BY_AGENT, BY_SYSTEM]);
		});

		it('tells the action that creates and the one that deletes a document from a change to it', async () => {
			const ref = await newOrder();
			await record({ ref, action: 'CREATE', actor: BY_USER, after: DRAFT });
			await record({ ref, action: DocumentAction.DELETE, actor: BY_USER, before: DRAFT, after: DRAFT });

			const rows = await activityOf(ref);
			expect(rows.map((row) => row['action']).sort()).toEqual(['Created', 'Deleted']);
			expect(rows.find((row) => row['action'] === 'Created')).toMatchObject({
				updatedFields: null,
				previousValues: null,
				updatedValues: null
			});
		});

		it('leaves no row of an action that is rolled back', async () => {
			const ref = await newOrder();
			const confirmation = database.transaction(orm, async (manager) => {
				await database.writer.record(manager, {
					ref,
					action: DocumentAction.CONFIRM,
					actor: BY_USER,
					before: DRAFT,
					after: CONFIRMED
				});
				throw new Error('The posting was refused.');
			});

			await expect(confirmation).rejects.toThrow('The posting was refused.');
			expect(await activityOf(ref)).toEqual([]);
		});

		it('stays out of the general activity log, which checks no permission', async () => {
			const ref = await newOrder();
			await record({ ref, action: DocumentAction.CONFIRM, actor: BY_USER, before: DRAFT, after: CONFIRMED });
			await database.insert('activity_log', {
				tenantId: TENANT_ID,
				organizationId: ORGANIZATION_ID,
				employeeId: EMPLOYEE_ID,
				entity: 'Task',
				entityId: ref.id,
				action: 'Created'
			});

			expect(await activityOf(ref)).toHaveLength(2);
			const general = await database.generalActivity(orm, ORGANIZATION_ID, ref.id);
			expect(general.map((row) => row.entity)).toEqual(['Task']);
			expect(await historyOf(ref)).toHaveLength(1);
		});

		it("reads together with the owner's own log, in the order things happened", async () => {
			const ref = await newOrder();
			const placed: IDocumentHistoryEntry = {
				at: '2026-11-02T09:30:00.000Z',
				actor: BY_USER,
				action: 'PLACED'
			};
			// The same moment as 11:00 UTC, as an owner in another time zone writes it.
			const shipped: IDocumentHistoryEntry = {
				at: '2026-11-02T13:00:00.000+02:00',
				actor: BY_SYSTEM,
				action: 'SHIPPED'
			};
			orders.log.set(ref.id, [shipped, placed]);
			setClock('2026-11-02T10:00:00.250Z');
			await record({ ref, action: DocumentAction.CONFIRM, actor: BY_USER, before: DRAFT, after: CONFIRMED });
			setClock('2026-11-02T12:00:00.500Z');
			await record({
				ref,
				action: DocumentAction.CLOSE,
				actor: BY_USER,
				before: CONFIRMED,
				after: { state: BusinessDocumentState.CLOSED, version: 3 },
				reason: 'The rest is not needed.'
			});

			expect(await historyOf(ref)).toEqual([
				placed,
				{
					at: '2026-11-02T10:00:00.250Z',
					actor: BY_USER,
					action: 'CONFIRM',
					version: 2,
					data: { before: DRAFT, after: CONFIRMED }
				},
				shipped,
				{
					at: '2026-11-02T12:00:00.500Z',
					actor: BY_USER,
					action: 'CLOSE',
					version: 3,
					reason: 'The rest is not needed.',
					data: { before: CONFIRMED, after: { state: 'CLOSED', version: 3 } }
				}
			]);
		});

		it("answers 404 for another organization's document before its owner is asked", async () => {
			const ref = await newOrder();
			await record({ ref, action: DocumentAction.CONFIRM, actor: BY_USER, before: DRAFT, after: CONFIRMED });
			const reads = orders.logReads.length;

			database.signIn(TENANT_ADMIN);
			await expect(historyOf({ ...ref, organizationId: OTHER_ORGANIZATION_ID })).rejects.toBeInstanceOf(
				NotFoundException
			);
			expect(orders.logReads).toHaveLength(reads);
		});

		it('keeps the history of another organization from everybody but a tenant admin', async () => {
			const elsewhere = { ...(await newOrder()), organizationId: SISTER_ORGANIZATION_ID };
			const confirmed = {
				ref: elsewhere,
				action: DocumentAction.CONFIRM,
				actor: BY_USER,
				before: DRAFT,
				after: CONFIRMED
			};

			await expect(record(confirmed)).rejects.toBeInstanceOf(NotFoundException);
			expect(await activityOf(elsewhere)).toEqual([]);

			database.signIn(TENANT_ADMIN);
			await record(confirmed);
			expect(await activityOf(elsewhere)).toHaveLength(1);

			const ofAnotherTenant = { ...confirmed, ref: { ...elsewhere, organizationId: OTHER_ORGANIZATION_ID } };
			await expect(record(ofAnotherTenant)).rejects.toBeInstanceOf(NotFoundException);
			expect(await activityOf(elsewhere)).toHaveLength(1);
		});

		it('names the tenant to the owner whose log it reads', async () => {
			const ref = await newOrder();
			await historyOf(ref);

			expect(orders.logReads.at(-1)).toEqual({ ...ref, tenantId: TENANT_ID });
		});
	});
});
