/**
 * The plugin's migration set: the platform receives it with the plugin, numbered inside the plugin's own range, and
 * each migration opens under the lock of the set.
 */
// The core barrel boots the whole application graph; the set calls only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import 'reflect-metadata';
import { QueryRunner } from 'typeorm';
import { getMigrationsFromPlugins } from '@gauzy/plugin';
import { AiAgentsPlugin } from '../ai-agents.plugin';
import { startAiAgentsMigration } from './ai-agents-migration-start';
import { AI_AGENTS_MIGRATIONS } from './ai-agents-migrations';

/** A runner of one dialect that records each statement with its parameters. */
function recordingRunner(type: string): { queryRunner: QueryRunner; statements: unknown[][] } {
	const statements: unknown[][] = [];
	const query = async (sql: string, parameters?: unknown[]) => {
		statements.push([sql, parameters]);
		return [];
	};
	return { queryRunner: { connection: { options: { type } }, query } as unknown as QueryRunner, statements };
}

describe('AI agents migration set', () => {
	it('hands its migrations to the platform with the plugin, oldest first', () => {
		expect(getMigrationsFromPlugins([AiAgentsPlugin])).toEqual(AI_AGENTS_MIGRATIONS);
		expect(AI_AGENTS_MIGRATIONS.map(({ name }) => name)).toEqual(['SeedAiAgentsFeature1791000081190']);
	});

	it('numbers every migration inside the range of the plugin, and names it as its class', () => {
		for (const Migration of AI_AGENTS_MIGRATIONS) {
			const timestamp = Number(/(\d{13})$/.exec(Migration.name)?.[1]);

			expect(timestamp).toBeGreaterThanOrEqual(1791000081100);
			expect(timestamp).toBeLessThanOrEqual(1791000081199);
			expect(new Migration().name).toBe(Migration.name);
		}
	});

	it.each([
		['postgres', 'postgres', [['SELECT pg_advisory_xact_lock(hashtext($1))', ['gauzy-ai-agents:migrations']]]],
		['mysql', 'mysql', []],
		['better-sqlite3', 'sqlite', []]
	])('opens a migration on %s as %s, waiting for other processes only on PostgreSQL', async (type, dialect, sent) => {
		const { queryRunner, statements } = recordingRunner(type);

		expect(await startAiAgentsMigration(queryRunner)).toBe(dialect);
		expect(statements).toEqual(sent);
	});
});
