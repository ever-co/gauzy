/** A SQLite database with the reminder tables the migration creates, and the platform rows reminders are set for. */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, EntitySchema } from 'typeorm';
import { INotificationDispatch, INotificationDispatchResult, NotificationDispatchOutcomeEnum } from '@gauzy/contracts';
import { Employee, notificationCategoryFilingOf } from '@gauzy/core';
import { CreateReminderAndRecognitionTables1791000032130 } from '../../database/migrations/1791000032130-CreateReminderAndRecognitionTables';
import { Reminder } from '../reminder.entity';

const base = {
	id: { type: String, primary: true, generated: 'uuid' as const },
	tenantId: { type: String, nullable: true },
	organizationId: { type: String, nullable: true },
	isActive: { type: Boolean, nullable: true, default: true },
	isArchived: { type: Boolean, nullable: true, default: false },
	deletedAt: { type: Date, nullable: true, deleteDate: true as const },
	createdAt: { type: Date, createDate: true as const },
	updatedAt: { type: Date, updateDate: true as const }
};

const reminderSchema = new EntitySchema<Reminder>({
	name: 'Reminder',
	target: Reminder,
	tableName: 'reminder',
	columns: {
		...base,
		ownerUserId: { type: String, nullable: true },
		recipientUserId: { type: String },
		recipientEmployeeId: { type: String, nullable: true },
		recordType: { type: String, nullable: true },
		recordId: { type: String, nullable: true },
		remindAt: { type: Date },
		sourceRemindAt: { type: Date, nullable: true },
		title: { type: String },
		note: { type: String, nullable: true },
		category: { type: String },
		status: { type: String },
		sentAt: { type: Date, nullable: true },
		timesSet: { type: Number, default: 1 },
		source: { type: String },
		sourceKey: { type: String, nullable: true },
		runId: { type: String, nullable: true }
	}
});

const employeeSchema = new EntitySchema({
	name: 'Employee',
	target: Employee as never,
	tableName: 'employee',
	columns: { ...base, userId: { type: String, nullable: true } }
});

/** The records of the kind the specs remind of. */
export const PROBE_ENTITY = 'ReminderProbe';

const probeSchema = new EntitySchema({
	name: PROBE_ENTITY,
	tableName: 'reminder_probe',
	columns: { ...base }
});

const PLATFORM_TABLES = [
	`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "user" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "employee" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar, "organizationId" varchar, "isActive" boolean DEFAULT (1), "isArchived" boolean DEFAULT (0), "deletedAt" datetime, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "userId" varchar)`,
	`CREATE TABLE "reminder_probe" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar, "organizationId" varchar, "isActive" boolean DEFAULT (1), "isArchived" boolean DEFAULT (0), "deletedAt" datetime, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')))`
];

export interface IPersonFixture {
	tenantId: string;
	organizationId: string;
	userId: string;
	employeeId: string;
}

/** One database per test, and any number of processes over it: every process has a connection of its own. */
export class ReminderDatabase {
	private readonly directory = mkdtempSync(join(tmpdir(), 'gauzy-reminders-'));
	private file = '';
	private readonly processes: DataSource[] = [];

	/** An empty database with the reminder tables; the connection of the first process. */
	async create(): Promise<DataSource> {
		this.file = join(this.directory, `${randomUUID()}.sqlite3`);
		const dataSource = await this.connect();
		for (const table of PLATFORM_TABLES) {
			await dataSource.query(table);
		}
		const queryRunner = dataSource.createQueryRunner();
		await new CreateReminderAndRecognitionTables1791000032130().up(queryRunner);
		await queryRunner.release();
		return dataSource;
	}

	/** The connection of one more process. */
	async connect(): Promise<DataSource> {
		const dataSource = new DataSource({
			type: 'better-sqlite3',
			database: this.file,
			entities: [reminderSchema, employeeSchema, probeSchema],
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		this.processes.push(dataSource);
		return dataSource;
	}

	async closeAll(): Promise<void> {
		for (const dataSource of this.processes.splice(0)) {
			await dataSource.destroy();
		}
	}

	remove(): void {
		rmSync(this.directory, { recursive: true, force: true });
	}
}

/** A tenant with one organization, both known to the foreign keys. */
export async function addOrganization(dataSource: DataSource): Promise<{ tenantId: string; organizationId: string }> {
	const scope = { tenantId: randomUUID(), organizationId: randomUUID() };
	await dataSource.query(`INSERT INTO "tenant" ("id") VALUES (?)`, [scope.tenantId]);
	await dataSource.query(`INSERT INTO "organization" ("id") VALUES (?)`, [scope.organizationId]);
	return scope;
}

/** A user with an active employee record in the organization. */
export async function addPerson(
	dataSource: DataSource,
	scope: { tenantId: string; organizationId: string }
): Promise<IPersonFixture> {
	const person = { ...scope, userId: randomUUID(), employeeId: randomUUID() };
	await dataSource.query(`INSERT INTO "user" ("id") VALUES (?)`, [person.userId]);
	await dataSource.query(
		`INSERT INTO "employee" ("id", "tenantId", "organizationId", "userId") VALUES (?, ?, ?, ?)`,
		[person.employeeId, person.tenantId, person.organizationId, person.userId]
	);
	return person;
}

/** A record of the probe type. */
export async function addProbe(
	dataSource: DataSource,
	scope: { tenantId: string; organizationId: string | null }
): Promise<string> {
	const id = randomUUID();
	await dataSource.query(`INSERT INTO "reminder_probe" ("id", "tenantId", "organizationId") VALUES (?, ?, ?)`, [
		id,
		scope.tenantId,
		scope.organizationId
	]);
	return id;
}

/** The platform's dispatcher as the sweep sees it: one notice per dedupe key and person, none for an undeclared category. */
export class DispatcherDouble {
	readonly filed: INotificationDispatch[] = [];
	/** How many notices reached it, those of a key it filed before included. */
	calls = 0;
	/** Runs before a notice is filed; what it throws fails the dispatch. */
	before: () => Promise<void> | void = () => undefined;
	outcome = NotificationDispatchOutcomeEnum.SENT;

	async notify(dispatch: INotificationDispatch): Promise<INotificationDispatchResult> {
		this.calls++;
		notificationCategoryFilingOf(dispatch.category);
		await this.before();
		const receiptOf = ({ dedupeKey, recipients }: INotificationDispatch) =>
			`${dedupeKey} ${recipients[0].employeeId}`;
		const isFiled = this.filed.some((filed) => receiptOf(filed) === receiptOf(dispatch));
		const outcome = isFiled ? NotificationDispatchOutcomeEnum.ALREADY_SENT : this.outcome;
		if (outcome === NotificationDispatchOutcomeEnum.SENT) {
			this.filed.push(dispatch);
		}
		const recipients = dispatch.recipients.map(({ employeeId }) => ({ employeeId, notificationId: null, outcome }));
		return { recipients };
	}
}
