import '../core/entities/internal';

import { DataSource, EntitySchema } from 'typeorm';
import { RequestContext } from '../core/context';
import { AuthService } from './auth.service';

/**
 * A workspace sign-in names the team to open next, and the team is stored on the user. A team of another tenant is
 * left out, and the sign-in goes on as it does without one. The teams are read from a real SQLite table.
 */
const TENANT = '7b000000-0000-4000-8000-00000000000a';
const OTHER_TENANT = '7b000000-0000-4000-8000-00000000000b';
const ORGANIZATION = '7b000000-0000-4000-8000-0000000000a1';
const TEAM = '7b000000-0000-4000-8000-0000000000d1';
const FOREIGN_TEAM = '7b000000-0000-4000-8000-0000000000d2';

const TeamSchema = new EntitySchema<any>({
	name: 'TeamSpecRow',
	tableName: 'team_spec_row',
	columns: { id: { primary: true, type: 'varchar' }, tenantId: { type: 'varchar', nullable: true } }
});

const UserSchema = new EntitySchema<any>({
	name: 'UserSpecRow',
	tableName: 'user_spec_row',
	columns: { id: { primary: true, type: 'varchar' }, lastTeamId: { type: 'varchar', nullable: true } },
	relations: { lastTeam: { type: 'many-to-one', target: 'TeamSpecRow', joinColumn: { name: 'lastTeamId' } } }
});

describe('AuthService.workspaceSigninVerifyToken: the team a sign-in names', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [TeamSchema, UserSchema],
			synchronize: true,
			logging: false
		});
		await dataSource.initialize();
		await dataSource.getRepository('TeamSpecRow').insert([
			{ id: TEAM, tenantId: TENANT },
			{ id: FOREIGN_TEAM, tenantId: OTHER_TENANT }
		]);
	});

	afterAll(async () => {
		await dataSource?.destroy();
	});

	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentIp').mockReturnValue('203.0.113.7');
		jest.spyOn(RequestContext, 'currentUserAgent').mockReturnValue('jest');
	});

	afterEach(() => jest.restoreAllMocks());

	/** Signs a member of `tenantId` in, and answers the session with what was stored on the user. */
	const signIn = async (lastTeamId: string | undefined, tenantId: string | null = TENANT) => {
		const user = {
			id: 'user-1',
			email: 'pat@example.com',
			tenantId,
			lastOrganizationId: null,
			hash: 'stored-hash',
			isActive: true,
			isArchived: false
		};
		const { manager, metadata } = dataSource.getRepository('UserSpecRow');
		const setLastOrganizationAndTeam = jest.fn(async () => undefined);
		const service: AuthService = Object.create(AuthService.prototype);
		Object.assign(service, {
			ormType: 'typeorm',
			logger: { error: jest.fn(), warn: jest.fn(), log: jest.fn(), debug: jest.fn() },
			employeeService: { findOneByUserId: jest.fn(async () => null) },
			typeOrmUserRepository: { manager, metadata, findOneOrFail: jest.fn(async () => user) },
			userService: {
				setLastOrganizationAndTeam,
				setCurrentRefreshToken: jest.fn(async () => undefined),
				setUserLastLoginTimestamp: jest.fn(async () => undefined)
			},
			resolveDefaultOrganizationId: jest.fn(async () => ORGANIZATION),
			hasActiveOrganizationMembership: jest.fn(async () => true),
			getJwtAccessToken: jest.fn(async () => 'access'),
			getJwtRefreshToken: jest.fn(async () => 'refresh')
		});
		const token = (service as any).generateToken(user, 'ABC123');
		const session = await service.workspaceSigninVerifyToken({ email: user.email, token, lastTeamId } as any);
		return { session, stored: setLastOrganizationAndTeam.mock.calls };
	};

	it('leaves out a team of another tenant, and still signs in', async () => {
		const { session, stored } = await signIn(FOREIGN_TEAM);

		expect(session.token).toBe('access');
		expect(stored).toEqual([['user-1', ORGANIZATION, undefined]]);
	});

	it('leaves out any team for a user who has no tenant yet', async () => {
		const { session, stored } = await signIn(FOREIGN_TEAM, null);

		expect(session.token).toBe('access');
		expect(stored).toEqual([['user-1', ORGANIZATION, undefined]]);
	});

	it('still stores a team of the tenant', async () => {
		const { stored } = await signIn(TEAM);

		expect(stored).toEqual([['user-1', ORGANIZATION, TEAM]]);
	});

	it('still signs in without a team', async () => {
		const { session, stored } = await signIn(undefined);

		expect(session.token).toBe('access');
		expect(stored).toEqual([['user-1', ORGANIZATION, undefined]]);
	});
});
