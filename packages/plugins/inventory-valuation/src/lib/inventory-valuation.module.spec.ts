/** The plugin's module built by Nest beside both ORMs, as the platform builds it under `DB_ORM=mikro-orm`. */
jest.mock('@gauzy/core', () => jest.requireActual('./testing/core-stand-in').coreStandIn());

import 'reflect-metadata';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { EntityCaseNamingStrategy, EntityRepository } from '@mikro-orm/core';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

jest.setTimeout(120_000);

describe('InventoryValuationModule', () => {
	const previousOrm = process.env['DB_ORM'];
	let plugin: typeof import('./inventory-valuation.module');
	let app: TestingModule;

	beforeAll(async () => {
		process.env['DB_ORM'] = 'mikro-orm';
		plugin = await import('./inventory-valuation.module');
		app = await Test.createTestingModule({
			imports: [
				TypeOrmModule.forRoot({
					type: 'better-sqlite3',
					database: ':memory:',
					autoLoadEntities: true,
					synchronize: false
				}),
				MikroOrmModule.forRoot({
					driver: BetterSqliteDriver,
					dbName: ':memory:',
					autoLoadEntities: true,
					namingStrategy: EntityCaseNamingStrategy
				}),
				plugin.InventoryValuationModule
			]
		}).compile();
	});

	afterAll(async () => {
		await app?.close();
		if (previousOrm === undefined) {
			delete process.env['DB_ORM'];
			return;
		}
		process.env['DB_ORM'] = previousOrm;
	});

	/** The entity and table a repository reads, taken from its own ORM's connection. */
	function servedBy(repository: Repository<object> | EntityRepository<object>): string[] {
		if (repository instanceof Repository) {
			return [`TypeOrm${repository.metadata.name}Repository`, repository.metadata.tableName];
		}
		const metadata = repository.getEntityManager().getMetadata().get(repository['getEntityName']());
		return [`MikroOrm${metadata.className}Repository`, metadata.tableName];
	}

	it('resolves each repository on the entity it is named after, on the table both ORMs share', () => {
		const served = plugin.INVENTORY_VALUATION_REPOSITORIES.map((token) => servedBy(app.get(token)));

		expect(served.map(([name]) => name)).toEqual(
			plugin.INVENTORY_VALUATION_REPOSITORIES.map((token) => token.name)
		);
		const tables = Object.fromEntries(served);
		for (const [name, table] of served) {
			expect({ name, table }).toEqual({ name, table: tables[name.replace(/^MikroOrm/, 'TypeOrm')] });
		}
	});
});
