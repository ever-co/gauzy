import '../core/entities/internal';

import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { EventBus } from '@nestjs/cqrs';
import { DataSource } from 'typeorm';
import { BaseEntityEnum, ID, IPoll, IPollCreateInput, IPollView, PollStatusEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context/request-context';
import { Organization, Poll, PollOption, PollVote, Tenant, User } from '../core/entities/internal';
import { BaseEntitySubscriber } from '../core/entities/subscribers/base.entity.subscriber';
import { insertRow } from '../database/testing/insert-row';
import { IPollHost, IPollHostAccessPolicy, PollHostAction } from './poll-host-access.policy';
import { PollHostAccessRegistry } from './poll-host-access.registry';
import { PollEvent } from './poll.event';
import { POLL_CLOSED, PollService } from './poll.service';

/** Booting the whole entity graph on SQLite takes a while. */
const TIMEOUT = 600_000;

const TENANT = '64391000-0000-4000-8000-000000000001';
const ORGANIZATION = '64391000-0000-4000-8000-000000000002';
const MARIE = '64391000-0000-4000-8000-000000000010';
const PAUL = '64391000-0000-4000-8000-000000000011';
/** Reads the thread, and may not vote on its polls. */
const LEA = '64391000-0000-4000-8000-000000000012';
/** Cannot read the thread at all. */
const OMAR = '64391000-0000-4000-8000-000000000013';
const THREAD = '64391000-0000-4000-8000-000000000020';
const GUEST = 'c'.repeat(64);

/**
 * What happens elsewhere once the policy let the caller take an action, when a case says: another request's write
 * landing between the service's checks and its own work.
 */
let meanwhile: ((action: PollHostAction) => Promise<void>) | null = null;

/**
 * The host of these tests, a comment thread of Acme Studio: everyone but Omar reads it, everyone who reads it adds polls
 * and votes but Lea, and only a poll's author closes or deletes it.
 */
class ThreadPollHostPolicy implements IPollHostAccessPolicy {
	readonly entity = BaseEntityEnum.Comment;

	async findHost(action: PollHostAction, entityId: ID, poll?: IPoll): Promise<IPollHost | null> {
		const caller = RequestContext.currentUserId();
		const isThread = entityId === THREAD;
		const readsThread = isThread && caller !== OMAR;
		if (!readsThread) {
			return null;
		}
		if (!mayAct(action, caller, poll)) {
			return null;
		}
		if (meanwhile) {
			await meanwhile(action);
		}
		return { id: THREAD, organizationId: ORGANIZATION };
	}
}

function mayAct(action: PollHostAction, caller: ID | null, poll?: IPoll): boolean {
	if (action === 'read') {
		return true;
	}
	if (action === 'create' || action === 'vote') {
		return caller !== LEA;
	}
	return poll?.createdByUserId === caller;
}

/** Puts an environment variable back as it was, absent included. */
function restoreEnv(name: string, value: string | undefined): void {
	if (value === undefined) {
		delete process.env[name];
		return;
	}
	process.env[name] = value;
}

describe('PollService on SQLite', () => {
	let dataSource: DataSource;
	let service: PollService;
	/** Nobody while the rows of the tenant are seeded: the base entity's listener stamps the caller as their author. */
	let caller: ID | null = null;
	const published: PollEvent[] = [];

	/** Runs a call as one person, then goes back to the caller before it. */
	async function as<T>(userId: ID | null, call: () => Promise<T>): Promise<T> {
		const previous = caller;
		caller = userId;
		try {
			return await call();
		} finally {
			caller = previous;
		}
	}

	/** The error a call fails with. */
	async function failureOf(call: () => Promise<unknown>): Promise<unknown> {
		try {
			await call();
		} catch (error) {
			return error;
		}
		throw new Error('The call did not fail.');
	}

	function newPoll(changes: Partial<IPollCreateInput> = {}): IPollCreateInput {
		return {
			entity: BaseEntityEnum.Comment,
			entityId: THREAD,
			question: 'Offsite date?',
			options: ['Friday', 'Monday', 'Tuesday'],
			...changes
		};
	}

	function optionId(view: IPollView, label: string): ID {
		const option = view.options.find((candidate) => candidate.label === label);
		if (!option) {
			throw new Error(`No option ${label}.`);
		}
		return option.id;
	}

	function countsOf(view: IPollView): Record<string, number | null> {
		return Object.fromEntries(view.options.map((option) => [option.label, option.votes]));
	}

	beforeAll(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		jest.spyOn(RequestContext, 'currentTenantId').mockImplementation(() => TENANT);
		jest.spyOn(RequestContext, 'currentUserId').mockImplementation(() => caller);
		const { coreEntities } = require('../core/entities');
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			synchronize: true,
			entities: coreEntities,
			subscribers: [BaseEntitySubscriber],
			logging: false
		});
		await dataSource.initialize();

		await insertRow(dataSource, Tenant, { id: TENANT, name: 'Acme' });
		await insertRow(dataSource, Organization, { id: ORGANIZATION, tenantId: TENANT, name: 'Acme Studio' });
		for (const [id, email] of [
			[MARIE, 'marie@example.com'],
			[PAUL, 'paul@example.com'],
			[LEA, 'lea@example.com'],
			[OMAR, 'omar@example.com']
		]) {
			await insertRow(dataSource, User, { id, tenantId: TENANT, email });
		}

		const registry = new PollHostAccessRegistry();
		registry.register(new ThreadPollHostPolicy());
		const eventBus = { publish: (event: PollEvent) => published.push(event) } as unknown as EventBus;
		service = new PollService(
			dataSource.getRepository(Poll) as never,
			dataSource.getRepository(PollVote) as never,
			registry,
			eventBus
		);
	}, TIMEOUT);

	afterAll(async () => {
		await dataSource?.destroy();
		jest.restoreAllMocks();
	});

	beforeEach(() => {
		caller = MARIE;
		published.length = 0;
		meanwhile = null;
	});

	describe('adding a poll', () => {
		it('stores it on the host record, in its organization, with its options in order and Marie as its author', async () => {
			const view = await service.create(newPoll({ options: [' Friday ', 'Monday'] }));

			expect(view).toMatchObject({
				entity: BaseEntityEnum.Comment,
				entityId: THREAD,
				organizationId: ORGANIZATION,
				status: PollStatusEnum.OPEN,
				totalVotes: 0,
				createdByUserId: MARIE,
				myOptionIds: []
			});
			expect(view.options.map((option) => [option.label, option.position, option.votes])).toEqual([
				['Friday', 0, 0],
				['Monday', 1, 0]
			]);
			expect(published.map((event) => [event.type, event.poll.id, event.actorUserId])).toEqual([
				['created', view.id, MARIE]
			]);
		});

		it('announces nothing when it joins a host’s transaction, which may still roll back', async () => {
			const rolledBack = await failureOf(() =>
				dataSource.transaction(async (manager) => {
					await service.create(newPoll({ question: 'Team lunch on Friday?' }), manager);
					throw new Error('The host could not store its message.');
				})
			);

			expect((rolledBack as Error).message).toBe('The host could not store its message.');
			expect(published).toEqual([]);
			expect(await dataSource.getRepository(Poll).count({ where: { question: 'Team lunch on Friday?' } })).toBe(
				0
			);
		});

		it('refuses a record type without a host policy, a record Omar cannot read, and Lea, who may not add one', async () => {
			const broadcast = await failureOf(() => service.create(newPoll({ entity: BaseEntityEnum.Broadcast })));
			expect(broadcast).toBeInstanceOf(BadRequestException);
			expect((broadcast as Error).message).toBe('A Broadcast cannot carry polls.');

			expect(await as(OMAR, () => failureOf(() => service.create(newPoll())))).toBeInstanceOf(NotFoundException);
			expect(await as(LEA, () => failureOf(() => service.create(newPoll())))).toBeInstanceOf(ForbiddenException);
			expect(await failureOf(() => service.create(newPoll({ options: ['Friday'] })))).toBeInstanceOf(
				BadRequestException
			);
		});
	});

	describe('one vote per voter', () => {
		it('replaces a voter’s ballot with their next one, and counts them once', async () => {
			const poll = await service.create(newPoll());
			const friday = optionId(poll, 'Friday');

			await service.vote(poll.id, { optionIds: [friday] });
			const again = await service.vote(poll.id, { optionIds: [friday] });

			expect(again.totalVotes).toBe(1);
			expect(countsOf(again)).toEqual({ Friday: 1, Monday: 0, Tuesday: 0 });
			expect(again.myOptionIds).toEqual([friday]);
			expect(await dataSource.getRepository(PollVote).count({ where: { pollId: poll.id } })).toBe(1);
		});

		it('keeps one ballot when Marie answers twice at the same moment, from two devices', async () => {
			const poll = await service.create(newPoll());
			const friday = optionId(poll, 'Friday');
			const monday = optionId(poll, 'Monday');

			await Promise.allSettled([
				service.vote(poll.id, { optionIds: [friday] }),
				service.vote(poll.id, { optionIds: [monday] })
			]);

			const view = await service.findOne(poll.id);
			expect(view.totalVotes).toBe(1);
			expect(view.myOptionIds).toHaveLength(1);
			expect(Object.values(countsOf(view)).reduce((sum, votes) => sum + (votes ?? 0), 0)).toBe(1);
			expect(await dataSource.getRepository(PollVote).count({ where: { pollId: poll.id } })).toBe(1);
		});

		it('shows counts that agree with the number of voters when a ballot lands while the poll is read', async () => {
			const poll = await service.create(newPoll());
			meanwhile = async (action) => {
				if (action !== 'read') {
					return;
				}
				meanwhile = null;
				await as(PAUL, () => service.vote(poll.id, { optionIds: [optionId(poll, 'Friday')] }));
			};

			const view = await service.findOne(poll.id);

			const counted = Object.values(countsOf(view)).reduce((sum, votes) => sum + (votes ?? 0), 0);
			expect(counted).toBe(view.totalVotes);
			expect((await service.findOne(poll.id)).totalVotes).toBe(1);
		});

		it('counts each voter once on a poll of several answers, up to its maximum', async () => {
			const poll = await service.create(newPoll({ multiple: true, maxChoices: 2 }));
			const [friday, monday, tuesday] = poll.options.map((option) => option.id);

			await service.vote(poll.id, { optionIds: [friday, monday] });
			const view = await as(PAUL, () => service.vote(poll.id, { optionIds: [monday] }));

			expect(view.totalVotes).toBe(2);
			expect(countsOf(view)).toEqual({ Friday: 1, Monday: 2, Tuesday: 0 });
			expect(view.options.map((option) => option.percentage)).toEqual([50, 100, 0]);
			expect(
				await failureOf(() => service.vote(poll.id, { optionIds: [friday, monday, tuesday] }))
			).toBeInstanceOf(BadRequestException);
		});
	});

	describe('change and withdraw', () => {
		it('moves a vote to another option, then takes it back', async () => {
			const poll = await service.create(newPoll());
			const friday = optionId(poll, 'Friday');
			const monday = optionId(poll, 'Monday');
			await service.vote(poll.id, { optionIds: [friday] });
			await as(PAUL, () => service.vote(poll.id, { optionIds: [friday] }));

			const changed = await service.vote(poll.id, { optionIds: [monday] });
			expect(changed.totalVotes).toBe(2);
			expect(countsOf(changed)).toEqual({ Friday: 1, Monday: 1, Tuesday: 0 });
			expect(changed.myOptionIds).toEqual([monday]);

			const withdrawn = await service.vote(poll.id, { optionIds: [] });
			expect(withdrawn.totalVotes).toBe(1);
			expect(countsOf(withdrawn)).toEqual({ Friday: 1, Monday: 0, Tuesday: 0 });
			expect(withdrawn.myOptionIds).toEqual([]);
			expect(published.filter((event) => event.type === 'changed')).toHaveLength(4);
		});

		it('keeps the first vote on a poll that does not let a vote be changed', async () => {
			const poll = await service.create(newPoll({ allowChange: false }));
			await service.vote(poll.id, { optionIds: [optionId(poll, 'Friday')] });

			const change = await failureOf(() => service.vote(poll.id, { optionIds: [optionId(poll, 'Monday')] }));
			const withdrawal = await failureOf(() => service.vote(poll.id, { optionIds: [] }));

			expect(change).toBeInstanceOf(ConflictException);
			expect(withdrawal).toBeInstanceOf(ConflictException);
			expect(countsOf(await service.findOne(poll.id))).toEqual({ Friday: 1, Monday: 0, Tuesday: 0 });
		});
	});

	describe('anonymous results hide voters', () => {
		it('shows counts and each voter their own choice, and nobody, its author included, who voted', async () => {
			const poll = await service.create(newPoll({ anonymous: true }));
			const friday = optionId(poll, 'Friday');
			const monday = optionId(poll, 'Monday');
			await service.vote(poll.id, { optionIds: [friday] });
			await as(PAUL, () => service.vote(poll.id, { optionIds: [monday] }));

			const marieView = await service.findOne(poll.id);
			expect(countsOf(marieView)).toEqual({ Friday: 1, Monday: 1, Tuesday: 0 });
			expect(marieView.options.every((option) => option.voterUserIds === undefined)).toBe(true);
			expect(marieView.myOptionIds).toEqual([friday]);
			expect((await as(PAUL, () => service.findOne(poll.id))).myOptionIds).toEqual([monday]);
			expect((await as(LEA, () => service.findOne(poll.id))).myOptionIds).toEqual([]);
		});

		it('keeps counting Marie once after a secret is configured, for a ballot she cast before there was one', async () => {
			const previous = { ENCRYPTION_KEY: process.env.ENCRYPTION_KEY, JWT_SECRET: process.env.JWT_SECRET };
			const poll = await service.create(newPoll({ anonymous: true, allowChange: false }));
			try {
				delete process.env.ENCRYPTION_KEY;
				delete process.env.JWT_SECRET;
				await service.vote(poll.id, { optionIds: [optionId(poll, 'Friday')] });

				process.env.ENCRYPTION_KEY = 'acme-poll-test-encryption-key';
				const again = await failureOf(() => service.vote(poll.id, { optionIds: [optionId(poll, 'Monday')] }));

				expect(again).toBeInstanceOf(ConflictException);
				expect((await service.findOne(poll.id)).myOptionIds).toEqual([optionId(poll, 'Friday')]);
				expect(await dataSource.getRepository(PollVote).count({ where: { pollId: poll.id } })).toBe(1);
			} finally {
				restoreEnv('ENCRYPTION_KEY', previous.ENCRYPTION_KEY);
				restoreEnv('JWT_SECRET', previous.JWT_SECRET);
			}
		});

		it('stores no voter, and no voter as the author of a row, and names no actor in its events', async () => {
			const poll = await service.create(newPoll({ anonymous: true }));
			await as(PAUL, () => service.vote(poll.id, { optionIds: [optionId(poll, 'Friday')] }));
			await as(PAUL, () => service.vote(poll.id, { optionIds: [optionId(poll, 'Monday')] }));

			const votes = await dataSource.getRepository(PollVote).find({ where: { pollId: poll.id } });
			expect(votes).toHaveLength(1);
			expect(votes[0]).toMatchObject({ voterUserId: null, createdByUserId: null, updatedByUserId: null });
			expect(votes[0].voterKeyHash).toMatch(/^[0-9a-f]{64}$/);
			const options = await dataSource.getRepository(PollOption).find({ where: { pollId: poll.id } });
			expect(options.map((option) => option.updatedByUserId)).toEqual([null, null, null]);
			const stored = await dataSource.getRepository(Poll).findOneBy({ id: poll.id });
			expect(stored?.updatedByUserId).toBeNull();
			expect(published.filter((event) => event.type === 'changed').map((event) => event.actorUserId)).toEqual([
				null,
				null
			]);
		});

		it('lists who chose each option on a poll that shows who voted', async () => {
			const poll = await service.create(newPoll());
			await service.vote(poll.id, { optionIds: [optionId(poll, 'Friday')] });
			await as(PAUL, () => service.vote(poll.id, { optionIds: [optionId(poll, 'Friday')] }));

			const view = await as(LEA, () => service.findOne(poll.id));

			expect(view.options[0].voterUserIds).toEqual([MARIE, PAUL]);
			expect(view.options[1].voterUserIds).toEqual([]);
		});
	});

	describe('closed poll refuses votes', () => {
		it('lets only the author close it, then refuses every vote, a withdrawal included', async () => {
			const poll = await service.create(newPoll());
			await as(PAUL, () => service.vote(poll.id, { optionIds: [optionId(poll, 'Monday')] }));

			expect(await as(PAUL, () => failureOf(() => service.close(poll.id)))).toBeInstanceOf(ForbiddenException);
			const closed = await service.close(poll.id);
			expect(closed.status).toBe(PollStatusEnum.CLOSED);
			expect(published.filter((event) => event.type === 'closed')).toHaveLength(1);

			const late = await as(PAUL, () => failureOf(() => service.vote(poll.id, { optionIds: [] })));
			expect(late).toBeInstanceOf(ConflictException);
			expect((late as Error).message).toBe(POLL_CLOSED);
			expect(countsOf(await service.close(poll.id))).toEqual({ Friday: 0, Monday: 1, Tuesday: 0 });
			expect(published.filter((event) => event.type === 'closed')).toHaveLength(1);
		});

		it('refuses a vote once the closing time has passed, before anything rewrites the poll', async () => {
			const poll = await service.create(newPoll({ closesAt: new Date(Date.now() + 60_000) }));
			await dataSource.getRepository(Poll).update({ id: poll.id }, { closesAt: new Date(Date.now() - 1000) });

			const late = await failureOf(() => service.vote(poll.id, { optionIds: [optionId(poll, 'Friday')] }));

			expect(late).toBeInstanceOf(ConflictException);
			expect((await service.findOne(poll.id)).status).toBe(PollStatusEnum.CLOSED);
		});

		it('keeps the counts of a poll that shows its results once closed until it closes', async () => {
			const poll = await service.create(newPoll({ resultsAfterClose: true }));
			await as(PAUL, () => service.vote(poll.id, { optionIds: [optionId(poll, 'Friday')] }));

			const open = await service.findOne(poll.id);
			expect(open.totalVotes).toBeNull();
			expect(countsOf(open)).toEqual({ Friday: null, Monday: null, Tuesday: null });
			expect(open.options[0].voterUserIds).toBeUndefined();

			const closed = await service.close(poll.id);
			expect(closed.totalVotes).toBe(1);
			expect(closed.options[0]).toMatchObject({ votes: 1, percentage: 100, voterUserIds: [PAUL] });
		});

		it('refuses a vote that reaches the ballot after the closing time passed, and counts nothing', async () => {
			const poll = await service.create(newPoll({ closesAt: new Date(Date.now() + 60_000) }));
			meanwhile = async (action) => {
				if (action === 'vote') {
					await dataSource
						.getRepository(Poll)
						.update({ id: poll.id }, { closesAt: new Date(Date.now() - 1000) });
				}
			};

			const late = await failureOf(() => service.vote(poll.id, { optionIds: [optionId(poll, 'Friday')] }));

			expect(late).toBeInstanceOf(ConflictException);
			expect(await dataSource.getRepository(PollVote).count({ where: { pollId: poll.id } })).toBe(0);
			expect(await dataSource.getRepository(Poll).findOneBy({ id: poll.id })).toMatchObject({ totalVotes: 0 });
		});

		it('refuses a vote on a poll withdrawn while the vote was checked, and counts nothing', async () => {
			const poll = await service.create(newPoll());
			meanwhile = async (action) => {
				if (action === 'vote') {
					await dataSource.getRepository(Poll).softDelete({ id: poll.id });
				}
			};

			const late = await failureOf(() => service.vote(poll.id, { optionIds: [optionId(poll, 'Friday')] }));

			expect(late).toBeInstanceOf(ConflictException);
			expect(await dataSource.getRepository(PollVote).count({ where: { pollId: poll.id } })).toBe(0);
			const withdrawn = await dataSource
				.getRepository(Poll)
				.findOne({ where: { id: poll.id }, withDeleted: true });
			expect(withdrawn?.totalVotes).toBe(0);
		});
	});

	describe('host access', () => {
		it('lets Lea read a poll but not vote, and answers Omar as if it did not exist', async () => {
			const poll = await service.create(newPoll());

			expect(
				(await as(LEA, () => service.findByHost({ entity: BaseEntityEnum.Comment, entityId: THREAD }))).length
			).toBeGreaterThan(0);
			expect(await as(LEA, () => failureOf(() => service.vote(poll.id, { optionIds: [] })))).toBeInstanceOf(
				ForbiddenException
			);
			expect(await as(OMAR, () => failureOf(() => service.findOne(poll.id)))).toBeInstanceOf(NotFoundException);
			expect(
				await as(OMAR, () =>
					failureOf(() => service.findByHost({ entity: BaseEntityEnum.Comment, entityId: THREAD }))
				)
			).toBeInstanceOf(NotFoundException);
		});

		it('lets a guest the host names vote once by their key hash', async () => {
			const poll = await service.create(newPoll());
			const friday = optionId(poll, 'Friday');

			await as(null, () => service.vote(poll.id, { optionIds: [friday] }, GUEST));
			const view = await as(null, () => service.vote(poll.id, { optionIds: [friday] }, GUEST));

			expect(view.totalVotes).toBe(1);
			expect(view.myOptionIds).toEqual([friday]);
			expect(
				await as(null, () => failureOf(() => service.vote(poll.id, { optionIds: [friday] })))
			).toBeInstanceOf(ForbiddenException);
			expect(await failureOf(() => service.vote(poll.id, { optionIds: [friday] }, 'not-a-hash'))).toBeInstanceOf(
				BadRequestException
			);
		});

		it('withdraws a poll only for its author, and then reads it as missing', async () => {
			const poll = await service.create(newPoll());

			expect(await as(PAUL, () => failureOf(() => service.delete(poll.id)))).toBeInstanceOf(ForbiddenException);
			await service.delete(poll.id);

			expect(await failureOf(() => service.findOne(poll.id))).toBeInstanceOf(NotFoundException);
			expect(await dataSource.getRepository(Poll).count({ where: { id: poll.id }, withDeleted: true })).toBe(1);
		});
	});
});
