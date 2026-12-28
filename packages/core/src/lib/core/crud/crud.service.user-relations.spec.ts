// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../entities/internal';

import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { DataSource, Table } from 'typeorm';
import { PermissionsEnum } from '@gauzy/contracts';
import { coreEntities } from '../entities';
import { User, UserOrganization } from '../entities/internal';
import { RequestContext } from '../context';
import { serializeAnswer } from '../interceptors/transform.interceptor';
import { TenantAwareCrudService } from './tenant-aware-crud.service';

const TIMEOUT = 5 * 60 * 1000;
const TENANT = '3e000000-0000-4000-8000-0000000000a1';
const USER = '3e000000-0000-4000-8000-0000000000c1';
const INVITE = '3e000000-0000-4000-8000-0000000000d1';
const OWN_TAG = '3e000000-0000-4000-8000-0000000000e1';
const SHARED_TAG = '3e000000-0000-4000-8000-0000000000e2';
const MEMBERSHIP = '3e000000-0000-4000-8000-0000000000f1';
const SOCIAL_ACCOUNT = '3e000000-0000-4000-8000-0000000000f2';

class UsersOfTheTenant extends TenantAwareCrudService<User> {}
class MembershipsOfTheTenant extends TenantAwareCrudService<UserOrganization> {}

/** What a list of users answers of the records behind them. Over the real entities, on SQLite. */
describe('the records behind a listed user', () => {
	let dataSource: DataSource;
	let users: UsersOfTheTenant;
	let memberships: MembershipsOfTheTenant;
	let granted: PermissionsEnum[];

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
		const { driver } = dataSource;
		const queryRunner = dataSource.createQueryRunner();
		const tables = [
			'Tenant',
			'User',
			'UserOrganization',
			'SocialAccount',
			'ImageAsset',
			'Invite',
			'Tag',
			'TagType',
			'Payment',
			'Invoice'
		];
		for (const name of tables) {
			await queryRunner.createTable(Table.create(dataSource.getMetadata(name), driver));
		}
		const tagRelations = dataSource.getMetadata('Tag').relations;
		for (const name of ['users', 'payments', 'invoices']) {
			const relation = tagRelations.find(({ propertyName }) => propertyName === name);
			await queryRunner.createTable(Table.create(relation.junctionEntityMetadata, driver));
		}

		await dataSource.getRepository('Tenant').insert({ id: TENANT, name: 'Own' });
		await dataSource.getRepository('User').insert({ id: USER, tenantId: TENANT, email: 'marie@example.com' });
		await dataSource.getRepository('Invite').insert({
			id: INVITE,
			tenantId: TENANT,
			email: 'marie@example.com',
			status: 'INVITED',
			token: 'token-of-the-invitation',
			code: 'CODE42',
			userId: USER
		});
		for (const [id, tenantId] of [[OWN_TAG, TENANT], [SHARED_TAG, null]]) {
			await dataSource.getRepository('Tag').insert({ id, tenantId, name: id, color: '#000000' });
			await dataSource.createQueryBuilder().relation('User', 'tags').of(USER).add(id);
		}

		await dataSource.getRepository('UserOrganization').insert({ id: MEMBERSHIP, tenantId: TENANT, userId: USER });
		await dataSource.getRepository('SocialAccount').insert({
			id: SOCIAL_ACCOUNT,
			tenantId: TENANT,
			userId: USER,
			provider: 'github',
			providerAccountId: 'account-of-marie',
			email: 'marie@example.com'
		});

		users = new UsersOfTheTenant(dataSource.getRepository(User), {} as never);
		memberships = new MembershipsOfTheTenant(dataSource.getRepository(UserOrganization), {} as never);
	}, TIMEOUT);

	afterAll(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	beforeEach(() => {
		granted = [];
		jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({ _req: {} } as never);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: 'reader', tenantId: TENANT } as never);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(false);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission: PermissionsEnum) =>
			granted.includes(permission)
		);
	});

	afterEach(() => jest.restoreAllMocks());

	/** The first user of the list, as its caller receives it. */
	async function answerOf(relations: string[]): Promise<any> {
		const list = await users.findAll({ relations } as never);
		const handler = { getHandler: () => answerOf, getClass: () => UsersOfTheTenant } as unknown as ExecutionContext;
		return (serializeAnswer(handler, list) as any).items[0];
	}

	describe('the invitations', () => {
		it('are refused without the grant of the invitation list', async () => {
			await expect(answerOf(['invites'])).rejects.toThrow(ForbiddenException);
		});

		it('are answered with it, without what accepts them', async () => {
			granted = [PermissionsEnum.ORG_INVITE_VIEW];

			const { invites } = await answerOf(['invites']);

			expect(invites).toHaveLength(1);
			expect(invites[0]).toMatchObject({ id: INVITE, email: 'marie@example.com', status: 'INVITED' });
			expect(invites[0]).not.toHaveProperty('token');
			expect(invites[0]).not.toHaveProperty('code');
		});
	});

	describe('the accounts they sign in with', () => {
		const accountOf = (user: { socialAccounts: object[] }) => user.socialAccounts[0];

		it('are answered where the read starts at the user, as for their own record', async () => {
			const user = await answerOf(['socialAccounts']);

			expect(accountOf(user)).toMatchObject({ id: SOCIAL_ACCOUNT, providerAccountId: 'account-of-marie' });
		});

		it('are refused where another row leads to the user', async () => {
			const read = memberships.findAll({ relations: ['user', 'user.socialAccounts'] } as never);

			await expect(read).rejects.toThrow(ForbiddenException);
		});

		it('are answered there with the grant of the user list', async () => {
			granted = [PermissionsEnum.ORG_USERS_VIEW];

			const { items } = await memberships.findAll({ relations: ['user', 'user.socialAccounts'] } as never);

			expect(accountOf(items[0].user as never)).toMatchObject({ id: SOCIAL_ACCOUNT });
		});

		it('do not keep the user of another row from being read', async () => {
			const { items } = await memberships.findAll({ relations: ['user'] } as never);

			expect(items[0].user).toMatchObject({ id: USER });
		});
	});

	describe('the tags', () => {
		it('are answered, the own one and the shared one', async () => {
			const { tags } = await answerOf(['tags']);

			expect(tags.map(({ id }) => id).sort()).toEqual([OWN_TAG, SHARED_TAG]);
		});

		// Both tags are on the user, so one refusal covers the own one and the shared one
		it.each(['payments', 'invoices'])('do not lead to their %s, whatever the grants', async (list) => {
			granted = [PermissionsEnum.ORG_PAYMENT_VIEW, PermissionsEnum.INVOICES_VIEW];

			await expect(answerOf([`tags.${list}`])).rejects.toThrow(ForbiddenException);
		});
	});
});
