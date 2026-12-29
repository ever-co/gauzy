// Must stay first: loads the entity graph before a service is read (see invite-accept.security.spec.ts).
import '../core/entities/internal';

import { BadRequestException } from '@nestjs/common';
import { DataSource, Repository, Table } from 'typeorm';
import { InvitationTypeEnum, InviteStatusEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { TenantAwareCrudService } from '../core/crud';
import { coreEntities } from '../core/entities';
import { Invite } from '../core/entities/internal';
import { MultiORMEnum } from '../core/utils';
import { InviteService } from './invite.service';

const TIMEOUT = 5 * 60 * 1000;
const TENANT = '5e000000-0000-4000-8000-0000000000a1';
const CALLER = '5e000000-0000-4000-8000-0000000000c1';
const INVITEE = '5e000000-0000-4000-8000-0000000000c2';
const INVITE = '5e000000-0000-4000-8000-0000000000d1';

/** An invitation somebody accepts while it is being sent again. Over the real table, on SQLite. */
describe('InviteService.resendEmail - an acceptance that lands during the resend', () => {
	let dataSource: DataSource;
	let invites: Repository<Invite>;
	let service: InviteService;
	let inviteUser: jest.Mock;
	/** What happens between the read of the invitation and its write. */
	let meanwhile: () => Promise<unknown>;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: coreEntities,
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		// Only the tables these reads join exist, so the keys that point at the others are not checked
		await dataSource.query('PRAGMA foreign_keys = OFF');
		const queryRunner = dataSource.createQueryRunner();
		for (const name of ['Tenant', 'User', 'Invite']) {
			await queryRunner.createTable(Table.create(dataSource.getMetadata(name), dataSource.driver));
		}
		await dataSource.getRepository('Tenant').insert({ id: TENANT, name: 'Own' });
		await dataSource.getRepository('User').insert({ id: CALLER, tenantId: TENANT, email: 'paul@example.com' });
		invites = dataSource.getRepository(Invite);
	}, TIMEOUT);

	afterAll(() => dataSource?.destroy());

	beforeEach(async () => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(CALLER);
		jest.spyOn(RequestContext, 'currentRoleName').mockReturnValue(RolesEnum.ADMIN);
		jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(true);
		jest.spyOn(RequestContext, 'hasAnyPermission').mockReturnValue(true);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: CALLER, tenantId: TENANT } as never);

		await invites.clear();
		await invites.insert({
			id: INVITE,
			tenantId: TENANT,
			email: 'marie@example.com',
			status: InviteStatusEnum.INVITED,
			token: 'token-sent-first',
			code: 'FIRST1'
		});

		meanwhile = async () => undefined;
		inviteUser = jest.fn();
		const dependencies = Array(InviteService.length).fill({}) as ConstructorParameters<typeof InviteService>;
		service = new InviteService(...dependencies);
		Object.assign(service, {
			logger: { warn: jest.fn(), error: jest.fn(), log: jest.fn() },
			configService: { get: () => 'https://app.example.com' },
			emailService: { inviteUser },
			userService: {
				findOneByIdString: jest.fn(async () => ({ id: CALLER, role: { name: RolesEnum.ADMIN } }))
			},
			typeOrmRepository: invites,
			findOneByIdString: jest.fn(async () => {
				const stored = await invites.findOneBy({ id: INVITE });
				await meanwhile();
				return { ...stored, organization: { tenantId: TENANT }, role: { name: RolesEnum.EMPLOYEE }, teams: [] };
			})
		});
	});

	afterEach(() => jest.restoreAllMocks());

	function resend() {
		const input = { inviteId: INVITE, inviteType: InvitationTypeEnum.USER };
		return service.resendEmail(input as never, 'en' as never);
	}

	/** What an acceptance writes (see `claimInvite`). */
	function accept() {
		return invites.update(
			{ id: INVITE, status: InviteStatusEnum.INVITED },
			{ status: InviteStatusEnum.ACCEPTED, userId: INVITEE }
		);
	}

	async function expectStillAccepted(): Promise<void> {
		const stored = await invites.findOneBy({ id: INVITE });
		expect(stored).toMatchObject({
			status: InviteStatusEnum.ACCEPTED,
			userId: INVITEE,
			token: 'token-sent-first',
			code: 'FIRST1'
		});
	}

	it('keeps the invitation accepted, mails nothing and answers as for an accepted one', async () => {
		meanwhile = accept;

		await expect(resend()).rejects.toThrow(new BadRequestException('This invitation has already been accepted.'));

		expect(inviteUser).not.toHaveBeenCalled();
		await expectStillAccepted();
	});

	it('compares the status in the write itself, so an acceptance right before it is kept too', async () => {
		const read = TenantAwareCrudService.prototype.findOneByWhereOptions;
		jest.spyOn(TenantAwareCrudService.prototype, 'findOneByWhereOptions').mockImplementation(
			async function (options) {
				const found = await read.call(this, options);
				await accept();
				return found;
			}
		);

		await expect(resend()).rejects.toThrow(BadRequestException);

		expect(inviteUser).not.toHaveBeenCalled();
		await expectStillAccepted();
	});

	it('states the status to MikroORM, and answers the same when it wrote nothing', async () => {
		const nativeUpdate = jest.fn(async () => 0);
		const findOne = jest.fn(async () => ({ id: INVITE }));
		Object.assign(service, { mikroOrmRepository: { nativeUpdate, findOne } });
		Object.defineProperty(service, 'ormType', { value: MultiORMEnum.MikroORM });
		Object.defineProperty(service, 'serialize', { value: (row: unknown) => row });

		await expect(resend()).rejects.toThrow(BadRequestException);

		expect(nativeUpdate).toHaveBeenCalledWith(
			expect.objectContaining({ id: INVITE, status: InviteStatusEnum.INVITED }),
			expect.objectContaining({ token: expect.any(String) })
		);
		expect(inviteUser).not.toHaveBeenCalled();
	});

	it('sends an invitation nobody accepted with the code and token it stores', async () => {
		await resend();

		const stored = await invites.findOneBy({ id: INVITE });
		expect(stored).toMatchObject({ status: InviteStatusEnum.INVITED, invitedByUserId: CALLER });
		expect(stored.token).not.toBe('token-sent-first');
		expect(inviteUser).toHaveBeenCalledWith(
			expect.objectContaining({ registerUrl: expect.stringContaining(stored.token) })
		);
	});
});
