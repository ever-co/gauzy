/**
 * This import must stay FIRST, before any import that pulls a core service: the entity graph has to finish
 * initializing before anything applies the custom validators. See invite-accept.security.spec.ts.
 */
import '../core/entities/internal';
import { FindOperator } from 'typeorm';
import { InvitationTypeEnum, InviteStatusEnum, LanguagesEnum, RolesEnum } from '@gauzy/contracts';
import { InviteLifecycleService } from './invite-lifecycle.service';
import { InviteService } from './invite.service';

const DAY = 24 * 3600 * 1000;
const SENT = new Date('2026-12-01T09:00:00.000Z');
const EXPIRES = new Date(SENT.getTime() + 14 * DAY);
const AFTER_HALF_LIFE = new Date('2026-12-08T10:00:00.000Z');
const SCOPE = { tenantId: 'tenant-acme', organizationId: 'organization-acme' };
const ACME = { id: SCOPE.organizationId, tenantId: SCOPE.tenantId, name: 'Acme' };

type Row = Record<string, any>;

/** Whether a stored value meets one condition of a `where`, for the conditions the service writes. */
function meets(value: unknown, condition: unknown): boolean {
	if (condition instanceof FindOperator) {
		if (condition.type === 'isNull') {
			return value === null || value === undefined;
		}
		if (condition.type === 'lessThan') {
			return value !== null && new Date(value as Date) < condition.value;
		}
		if (condition.type === 'moreThan') {
			return value !== null && new Date(value as Date) > condition.value;
		}
		if (condition.type === 'or') {
			const options = condition.value as unknown as FindOperator<unknown>[];
			return options.some((option) => meets(value, option));
		}
		throw new Error(`Unexpected operator ${condition.type}`);
	}
	if (condition instanceof Date) {
		return value instanceof Date && value.getTime() === condition.getTime();
	}
	return value === condition;
}

function matches(row: Row, where: Row): boolean {
	return Object.entries(where).every(([key, condition]) => meets(row[key], condition));
}

/** An invitation table in memory, shared by every server of a test. */
function inviteTable(rows: Row[]) {
	return {
		rows,
		find: jest.fn(async ({ where }: { where: Row }) =>
			rows.filter((row) => matches(row, where)).map((row) => ({ ...row }))
		),
		update: jest.fn(async (where: Row, changes: Row) => {
			const hit = rows.filter((row) => matches(row, where));
			hit.forEach((row) => Object.assign(row, changes));
			return { affected: hit.length };
		}),
		delete: jest.fn()
	};
}

function server(table: ReturnType<typeof inviteTable>, emailService: Record<string, jest.Mock>) {
	const inviteService = { typeOrmInviteRepository: table } as unknown as InviteService;
	const configService = { get: () => 'http://localhost:4200' };
	return new InviteLifecycleService(inviteService, emailService as any, configService as any);
}

function mailer() {
	return {
		inviteUser: jest.fn(async () => undefined),
		inviteEmployee: jest.fn(async () => undefined),
		inviteTeamMember: jest.fn(async () => undefined),
		isOfBlockedDomain: jest.fn(() => false)
	};
}

/** Marie's invitation to Acme as an employee, sent on 1 December for two weeks. */
function invitation(overrides: Row = {}): Row {
	return {
		id: 'invite-marie',
		...SCOPE,
		email: 'marie@example.com',
		token: 'token-marie',
		code: '123456',
		status: InviteStatusEnum.INVITED,
		createdAt: SENT,
		expireDate: EXPIRES,
		reminderSentAt: null,
		organization: ACME,
		role: { name: RolesEnum.EMPLOYEE },
		teams: [],
		invitedByUser: { id: 'user-leon', preferredLanguage: LanguagesEnum.FRENCH },
		...overrides
	};
}

describe('InviteLifecycleService', () => {
	it('sends the reminder of an invitation once, past the half of its life', async () => {
		const table = inviteTable([invitation()]);
		const emails = mailer();
		const lifecycle = server(table, emails);

		expect(await lifecycle.remindAtHalfLife(SCOPE, new Date('2026-12-08T08:00:00.000Z'))).toBe(0);
		expect(await lifecycle.remindAtHalfLife(SCOPE, AFTER_HALF_LIFE)).toBe(1);
		expect(await lifecycle.remindAtHalfLife(SCOPE, new Date('2026-12-09T10:00:00.000Z'))).toBe(0);

		expect(emails.inviteEmployee).toHaveBeenCalledTimes(1);
		expect(emails.inviteEmployee).toHaveBeenCalledWith({
			email: 'marie@example.com',
			organization: ACME,
			originUrl: 'http://localhost:4200',
			languageCode: LanguagesEnum.FRENCH,
			invitedByUser: { id: 'user-leon', preferredLanguage: LanguagesEnum.FRENCH },
			registerUrl: 'http://localhost:4200/#/auth/accept-invite?email=marie%40example.com&token=token-marie'
		});
		expect(table.rows[0].reminderSentAt).toEqual(new Date('2026-12-08T10:00:00.000Z'));
	});

	it('sends no reminder for an invitation to a domain the platform never emails', async () => {
		const table = inviteTable([invitation()]);
		const emails = mailer();
		emails.isOfBlockedDomain.mockReturnValue(true);

		expect(await server(table, emails).remindAtHalfLife(SCOPE, AFTER_HALF_LIFE)).toBe(0);

		expect(emails.isOfBlockedDomain).toHaveBeenCalledWith('marie@example.com');
		expect(emails.inviteEmployee).not.toHaveBeenCalled();
		expect(table.update).not.toHaveBeenCalled();
		expect(table.rows[0].reminderSentAt).toBeNull();
	});

	it('sends it once when two servers run the pass at the same time', async () => {
		const table = inviteTable([invitation()]);
		const emails = mailer();

		const counts = await Promise.all([
			server(table, emails).remindAtHalfLife(SCOPE, AFTER_HALF_LIFE),
			server(table, emails).remindAtHalfLife(SCOPE, AFTER_HALF_LIFE)
		]);

		expect(counts.reduce((total, count) => total + count, 0)).toBe(1);
		expect(emails.inviteEmployee).toHaveBeenCalledTimes(1);
	});

	it('tries again on the next pass when the email could not be sent', async () => {
		const table = inviteTable([invitation()]);
		const emails = mailer();
		emails.inviteEmployee.mockRejectedValueOnce(new Error('SMTP down'));
		const lifecycle = server(table, emails);

		expect(await lifecycle.remindAtHalfLife(SCOPE, AFTER_HALF_LIFE)).toBe(0);
		expect(table.rows[0].reminderSentAt).toBeNull();
		expect(await lifecycle.remindAtHalfLife(SCOPE, new Date('2026-12-08T11:00:00.000Z'))).toBe(1);
		expect(emails.inviteEmployee).toHaveBeenCalledTimes(2);
	});

	it('sends on a later pass a reminder whose server stopped before the email went out', async () => {
		const table = inviteTable([invitation()]);
		const emails = mailer();
		let serverStopped: () => void = () => undefined;
		const stopping = new Promise<void>((resolve) => {
			serverStopped = resolve;
		});
		emails.inviteEmployee.mockImplementationOnce(() => {
			serverStopped();
			return new Promise<undefined>(() => undefined);
		});

		void server(table, emails).remindAtHalfLife(SCOPE, AFTER_HALF_LIFE);
		await stopping;

		expect(await server(table, emails).remindAtHalfLife(SCOPE, new Date('2026-12-08T10:05:00.000Z'))).toBe(0);
		expect(await server(table, emails).remindAtHalfLife(SCOPE, new Date('2026-12-08T11:00:00.000Z'))).toBe(1);
		expect(emails.inviteEmployee).toHaveBeenCalledTimes(2);
		expect(table.rows[0].reminderSentAt).toEqual(new Date('2026-12-08T11:00:00.000Z'));
		expect(table.rows[0].reminderClaimedAt).toBeNull();
	});

	it('judges each invitation at the time the pass reaches it, so one that lapsed meanwhile gets no reminder', async () => {
		const table = inviteTable([
			invitation(),
			invitation({
				id: 'invite-nadia',
				email: 'nadia@example.com',
				expireDate: new Date('2026-12-08T10:01:00.000Z')
			})
		]);
		const emails = mailer();
		let clock = 0;
		const clockSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
		emails.inviteEmployee.mockImplementationOnce(async () => {
			clock += 2 * 60_000;
			return undefined;
		});

		try {
			expect(await server(table, emails).remindAtHalfLife(SCOPE, AFTER_HALF_LIFE)).toBe(1);
		} finally {
			clockSpy.mockRestore();
		}

		expect(emails.inviteEmployee).toHaveBeenCalledTimes(1);
		expect(emails.inviteEmployee).toHaveBeenCalledWith(expect.objectContaining({ email: 'marie@example.com' }));
		expect(table.rows[1].reminderClaimedAt ?? null).toBeNull();
	});

	it('leaves to a later pass an invitation resent after it was read, and reminds it with its new token', async () => {
		const table = inviteTable([invitation()]);
		const emails = mailer();
		const readRows = table.find.getMockImplementation();
		table.find.mockImplementationOnce(async (options) => {
			const read = await readRows(options);
			Object.assign(table.rows[0], { token: 'token-resent', code: '654321' });
			return read;
		});

		expect(await server(table, emails).remindAtHalfLife(SCOPE, AFTER_HALF_LIFE)).toBe(0);
		expect(emails.inviteEmployee).not.toHaveBeenCalled();

		expect(await server(table, emails).remindAtHalfLife(SCOPE, new Date('2026-12-08T11:00:00.000Z'))).toBe(1);
		expect(emails.inviteEmployee).toHaveBeenCalledWith(
			expect.objectContaining({
				registerUrl: 'http://localhost:4200/#/auth/accept-invite?email=marie%40example.com&token=token-resent'
			})
		);
	});

	it('reminds with the invitation email it was sent with: the team one with its code, or the user one', async () => {
		const table = inviteTable([
			invitation({ id: 'invite-team', teams: [{ id: 'team-a', name: 'Support' }] }),
			invitation({ id: 'invite-viewer', email: 'nadia@example.com', role: { name: RolesEnum.VIEWER } }),
			invitation({ id: 'invite-never', email: 'sofia@example.com', expireDate: null })
		]);
		const emails = mailer();

		expect(await server(table, emails).remindAtHalfLife(SCOPE, AFTER_HALF_LIFE)).toBe(2);

		expect(emails.inviteTeamMember).toHaveBeenCalledWith(
			expect.objectContaining({ teams: 'Support', inviteCode: '123456', email: 'marie@example.com' })
		);
		expect(emails.inviteUser).toHaveBeenCalledWith(
			expect.objectContaining({ email: 'nadia@example.com', role: RolesEnum.VIEWER })
		);
		expect(emails.inviteEmployee).not.toHaveBeenCalled();
	});

	it('reminds with the email of the type the invitation was sent as, whatever its teams and role', async () => {
		const table = inviteTable([
			invitation({
				id: 'invite-employee-with-team',
				inviteType: InvitationTypeEnum.EMPLOYEE,
				teams: [{ id: 'team-a', name: 'Support' }]
			}),
			invitation({
				id: 'invite-user-as-employee',
				email: 'nadia@example.com',
				inviteType: InvitationTypeEnum.USER
			}),
			invitation({ id: 'invite-team', email: 'sofia@example.com', inviteType: InvitationTypeEnum.TEAM })
		]);
		const emails = mailer();

		expect(await server(table, emails).remindAtHalfLife(SCOPE, AFTER_HALF_LIFE)).toBe(3);

		expect(emails.inviteEmployee).toHaveBeenCalledTimes(1);
		expect(emails.inviteEmployee).toHaveBeenCalledWith(expect.objectContaining({ email: 'marie@example.com' }));
		expect(emails.inviteUser).toHaveBeenCalledTimes(1);
		expect(emails.inviteUser).toHaveBeenCalledWith(
			expect.objectContaining({ email: 'nadia@example.com', role: RolesEnum.EMPLOYEE })
		);
		expect(emails.inviteTeamMember).toHaveBeenCalledTimes(1);
		expect(emails.inviteTeamMember).toHaveBeenCalledWith(
			expect.objectContaining({ email: 'sofia@example.com', teams: '', inviteCode: '123456' })
		);
	});

	it('marks the lapsed pending invitations EXPIRED and deletes nothing', async () => {
		const table = inviteTable([
			invitation({ id: 'invite-lapsed', expireDate: new Date('2026-12-01T00:00:00.000Z') }),
			invitation({ id: 'invite-open' }),
			invitation({ id: 'invite-accepted', status: InviteStatusEnum.ACCEPTED, expireDate: SENT }),
			invitation({ id: 'invite-never', expireDate: null }),
			invitation({ id: 'invite-other-organization', organizationId: 'organization-globex', expireDate: SENT })
		]);

		expect(await server(table, mailer()).expireLapsed(SCOPE, AFTER_HALF_LIFE)).toBe(1);

		expect(table.rows.map((row) => [row.id, row.status])).toEqual([
			['invite-lapsed', InviteStatusEnum.EXPIRED],
			['invite-open', InviteStatusEnum.INVITED],
			['invite-accepted', InviteStatusEnum.ACCEPTED],
			['invite-never', InviteStatusEnum.INVITED],
			['invite-other-organization', InviteStatusEnum.INVITED]
		]);
		expect(table.delete).not.toHaveBeenCalled();
	});
});
