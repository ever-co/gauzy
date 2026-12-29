/**
 * The plugin's module started by Nest beside both ORMs, as the API starts it: every repository it provides is built with
 * the connection it needs and reads its migrated table.
 */
const previousOrm = process.env['DB_ORM'];
process.env['DB_ORM'] = 'mikro-orm';

// The core barrel boots the whole application graph; the module needs the decorators and base classes only.
jest.mock('@gauzy/core', () => jest.requireActual('./testing/hr-core-stand-in').hrCoreStandIn());

import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { EntityCaseNamingStrategy } from '@mikro-orm/core';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Employee, OrganizationDepartment, OrganizationPosition, Skill } from '@gauzy/core';
import { HR_LIFECYCLE_ENTITIES } from './entities';
import { HrLifecycleModule } from './hr-lifecycle.module';
import { HR_LIFECYCLE_REPOSITORIES } from './repositories';
import { createPlatformTables, runTableMigration } from './testing/hr-record-database';

const ENTITIES = [Employee, OrganizationDepartment, OrganizationPosition, Skill, ...HR_LIFECYCLE_ENTITIES];

describe('HrLifecycleModule', () => {
	let directory: string;
	let app: TestingModule;

	beforeAll(async () => {
		directory = mkdtempSync(join(tmpdir(), 'hr-lifecycle-module-'));
		const database = join(directory, 'hr.sqlite3');
		app = await Test.createTestingModule({
			imports: [
				TypeOrmModule.forRoot({ type: 'better-sqlite3', database, entities: ENTITIES, synchronize: false }),
				MikroOrmModule.forRoot({
					driver: BetterSqliteDriver,
					dbName: database,
					entities: ENTITIES,
					namingStrategy: EntityCaseNamingStrategy,
					allowGlobalContext: true
				}),
				HrLifecycleModule
			]
		}).compile();
		await app.init();
		await createPlatformTables(app.get(DataSource));
		await runTableMigration(app.get(DataSource));
	}, 120_000);

	afterAll(async () => {
		await app?.close();
		rmSync(directory, { recursive: true, force: true });
		if (previousOrm === undefined) {
			delete process.env['DB_ORM'];
		} else {
			process.env['DB_ORM'] = previousOrm;
		}
	});

	it.each(HR_LIFECYCLE_REPOSITORIES.map((repository) => [repository.name, repository] as const))(
		'%s is built by Nest and reads its table',
		async (_name, repository) => {
			const built = app.select(HrLifecycleModule).get<{ count(): Promise<number> }>(repository, { strict: true });

			expect(built).toBeInstanceOf(repository);
			await expect(built.count()).resolves.toBe(0);
		}
	);
});
