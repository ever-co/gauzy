import * as dns from 'node:dns';
import * as dnsPromises from 'node:dns/promises';
import { BadRequestException } from '@nestjs/common';
import { DataSource, EntitySchema, Repository } from 'typeorm';
import { ICustomSmtp } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { AddCustomSmtpPublicHostOnly1791000095100 } from '../database/migrations/1791000095100-AddCustomSmtpPublicHostOnly';
import { SMTPUtils } from '../email-send/utils';
import { openPublicMailSocket } from '../email-send/mail-server-policy';
import { CustomSmtp } from './custom-smtp.entity';
import { CustomSmtpService } from './custom-smtp.service';
import { CustomSmtpSubscriber } from './custom-smtp.subscriber';

const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_TENANT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const KEY = 'GAUZY_SMTP_ALLOW_PRIVATE_NETWORK';

/** The table as it was before the migration, which adds the last column. */
const BASE_COLUMNS = {
	id: { primary: true, type: 'varchar', generated: 'uuid' },
	createdAt: { type: 'datetime', createDate: true },
	fromAddress: { type: 'varchar', nullable: true },
	host: { type: 'varchar' },
	port: { type: 'integer' },
	secure: { type: 'boolean', default: false },
	username: { type: 'varchar' },
	password: { type: 'varchar' },
	tenantId: { type: 'varchar', nullable: true },
	organizationId: { type: 'varchar', nullable: true }
} as const;

const CustomSmtpSchema = new EntitySchema<CustomSmtp>({
	name: 'CustomSmtp',
	tableName: 'custom_smtp',
	target: CustomSmtp,
	columns: { ...BASE_COLUMNS, isPublicHostOnly: { type: 'boolean', nullable: true } } as never,
	relations: {
		tenant: { type: 'many-to-one', target: 'Tenant', joinColumn: { name: 'tenantId' } },
		organization: { type: 'many-to-one', target: 'Organization', joinColumn: { name: 'organizationId' } }
	} as never
});

const idOnly = (name: string) =>
	new EntitySchema({ name, tableName: name.toLowerCase(), columns: { id: { primary: true, type: 'varchar' } } });

const settings = (host: string, port = 587) =>
	({ host, port, secure: false, username: 'user', password: 'pass', fromAddress: 'a@example.com' }) as ICustomSmtp;

describe('CustomSmtpService: the mail server a tenant names', () => {
	let dataSource: DataSource;
	let rows: Repository<CustomSmtp>;
	let service: CustomSmtpService;

	beforeEach(async () => {
		delete process.env[KEY];
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [CustomSmtpSchema, idOnly('Tenant'), idOnly('Organization')],
			subscribers: [CustomSmtpSubscriber]
		});
		await dataSource.initialize();
		const queryRunner = dataSource.createQueryRunner();
		await queryRunner.query(
			`CREATE TABLE "custom_smtp" ("id" varchar PRIMARY KEY, "createdAt" datetime DEFAULT (datetime('now')), ` +
				`"fromAddress" varchar, "host" varchar, "port" integer, "secure" boolean DEFAULT (0), ` +
				`"username" varchar, "password" varchar, "tenantId" varchar, "organizationId" varchar)`
		);
		await queryRunner.query(`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY)`);
		await queryRunner.query(`CREATE TABLE "organization" ("id" varchar PRIMARY KEY)`);
		await queryRunner.query(`INSERT INTO "tenant" ("id") VALUES (?), (?)`, [TENANT, OTHER_TENANT]);
		// Saved before the rule: two tenants, a server on the private network each.
		for (const [id, tenantId, host] of [
			['older', TENANT, '10.0.0.5'],
			['foreign', OTHER_TENANT, '10.0.0.6']
		]) {
			await queryRunner.query(
				`INSERT INTO "custom_smtp" ("id", "tenantId", "host", "port", "username", "password") ` +
					`VALUES (?, ?, ?, 587, 'user', 'old')`,
				[id, tenantId, host]
			);
		}
		const migration = new AddCustomSmtpPublicHostOnly1791000095100();
		await migration.up(queryRunner);
		await migration.down(queryRunner);
		await migration.up(queryRunner);
		await migration.up(queryRunner);

		rows = dataSource.getRepository(CustomSmtp);
		service = new CustomSmtpService(rows as never, {} as never);
		const user = { id: 'user', tenantId: TENANT } as never;
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue(user);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentEmployeeId').mockReturnValue(null as never);
		jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(true);
		resolvesTo('93.184.215.14');
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await dataSource.destroy();
	});

	function resolvesTo(address: string) {
		jest.spyOn(dnsPromises, 'lookup').mockResolvedValue([{ address, family: 4 }] as never);
		jest.spyOn(dns, 'lookup').mockImplementation(((_host: string, _options: unknown, callback: Function) =>
			callback(null, [{ address, family: 4 }])) as never);
	}

	const read = (id: string) => rows.findOneByOrFail({ id });

	it('saves a public one, held to the rule, and refuses a private one', async () => {
		const saved = await service.create(settings('mail.example.com'));
		expect((await read(saved.id as string)).isPublicHostOnly).toBe(true);

		await expect(service.create(settings('192.168.1.4'))).rejects.toThrow(KEY);
		resolvesTo('10.1.2.3');
		await expect(service.create(settings('mail.example.org'))).rejects.toThrow(BadRequestException);
		expect(await rows.count()).toBe(3);
	});

	it('lets an older private one get a new password, and no other private server or port', async () => {
		await service.update('older', { ...settings('10.0.0.5'), password: 'new' });
		expect(await read('older')).toMatchObject({ host: '10.0.0.5', isPublicHostOnly: null });
		const [{ password }] = await dataSource.query(`SELECT "password" FROM "custom_smtp" WHERE "id" = 'older'`);
		expect(password).toBe('new');

		await expect(service.update('older', settings('10.0.0.7'))).rejects.toThrow(KEY);
		await expect(service.update('older', settings('10.0.0.5', 6379))).rejects.toThrow(KEY);
		expect(await read('older')).toMatchObject({ host: '10.0.0.5', port: 587 });

		await service.update('older', settings('mail.example.com'));
		expect(await read('older')).toMatchObject({ host: 'mail.example.com', isPublicHostOnly: true });
	});

	it('holds an imported configuration to the rule, whatever its file says', async () => {
		const imported = await rows.save(rows.create({ ...settings('10.0.0.8'), isPublicHostOnly: null } as never));
		expect((await read((imported as unknown as CustomSmtp).id as string)).isPublicHostOnly).toBe(true);

		await rows.save({ id: 'older', host: '10.0.0.9', isPublicHostOnly: null } as never);
		expect(await read('older')).toMatchObject({ host: '10.0.0.9', isPublicHostOnly: true });
		await rows.save({ id: 'older', isPublicHostOnly: null } as never);
		expect((await read('older')).isPublicHostOnly).toBe(true);
	});

	it('answers for a private server before it connects, the same for every port', async () => {
		const verify = jest.spyOn(SMTPUtils, 'verifyTransporter').mockResolvedValue(true);
		await expect(service.verifyTransporter(settings('10.0.0.7', 25) as never)).rejects.toThrow(KEY);
		await expect(service.verifyTransporter(settings('10.0.0.7', 6379) as never)).rejects.toThrow(KEY);
		await expect(service.verifyTransporter(settings('10.0.0.6') as never)).rejects.toThrow(KEY);
		expect(verify).not.toHaveBeenCalled();

		expect(await service.verifyTransporter(settings('mail.example.com') as never)).toBe(true);
		expect(verify).toHaveBeenLastCalledWith(expect.anything(), openPublicMailSocket);
	});

	it('still validates the older private server of the same tenant', async () => {
		const verify = jest.spyOn(SMTPUtils, 'verifyTransporter').mockResolvedValue(true);
		expect(await service.verifyTransporter(settings('10.0.0.5') as never)).toBe(true);
		const [, getSocket] = verify.mock.lastCall ?? [];
		expect(getSocket).toBeDefined();
		expect(getSocket).not.toBe(openPublicMailSocket);
	});

	it('is held to the rule once an older one was seen at a public address', async () => {
		await service.holdToPublicHost('older');
		expect((await read('older')).isPublicHostOnly).toBe(true);
	});
});
