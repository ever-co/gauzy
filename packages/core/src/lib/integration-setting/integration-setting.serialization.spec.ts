// Prime the entity graph first: entering it through the entity file alone trips the pre-existing circular imports
// and the suite fails to LOAD rather than failing an assertion (same idiom as the other entity specs).
import '../core/entities/internal';

import { lastValueFrom, of } from 'rxjs';
import { instanceToPlain } from 'class-transformer';
import { EntitySchema, MikroORM, wrap } from '@mikro-orm/core';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { TransformInterceptor } from '../core/interceptors/transform.interceptor';
import { scrubIntegrationSettingSecret } from '../core/interceptors/integration-setting-secret-scrub';
import { IntegrationSetting } from './integration-setting.entity';
import { IntegrationSettingSubscriber } from './integration-setting.subscriber';
import { nonSecretSettingKeys } from './integration-setting.utils';

/**
 * Integration setting values in API responses.
 *
 * Every integration keeps its OAuth tokens, API keys and client secrets in `IntegrationSetting.settingsValue`, and
 * `GET /integration-tenant/:id?relations[]=settings` answers the settings. The subscriber masks them default-deny (a
 * value stays readable only when its name is on `nonSecretSettingKeys`), the whole value but a short tail.
 *
 * That masking reaches the client through class-transformer, which only works on a real entity. Under
 * `DB_ORM=mikro-orm`, `CrudService.serialize()` answers `wrap(entity).toJSON()`, a plain row that carries the stored
 * value, so the response walk masks every serialized setting as well.
 *
 * These tests run the same steps a request runs: the subscriber's `afterEntityLoad`, then the global
 * `TransformInterceptor` (`instanceToPlain` and the response walk). The last block runs MikroORM's own serializer on
 * an in-memory store, so a change in what it answers is caught too.
 */

/** The names the integration plugins store credentials under. */
const CREDENTIAL_NAMES = [
	'access_token',
	'refresh_token',
	'client_secret',
	'client_id',
	'accessToken',
	'accessTokenSecret',
	'consumerSecret',
	'requestToken',
	'requestTokenSecret',
	'zapier_access_token',
	'zapier_refresh_token',
	'oauth_access_token',
	'oauth_refresh_token',
	'apiKey',
	'apiSecret',
	'openAiSecretKey'
];

/** A token-sized value, assembled at runtime so secret scanners do not flag the fixture. */
function secretNo(index: number): string {
	return ['tok', '_', String(index).padStart(2, '0'), 'z'.repeat(30), 'TAIL'].join('');
}

/** True when any run of four characters from the secret, other than its trailing hint, survives into `masked`. */
function showsBody(secret: string, masked: unknown): boolean {
	const body = secret.slice(0, -4);
	for (let i = 0; i + 4 <= body.length; i++) {
		if (String(masked).includes(body.slice(i, i + 4))) {
			return true;
		}
	}
	return false;
}

/** The two members a client reads from an answered setting. */
function pair(answered: Record<string, unknown>): Record<string, unknown> {
	return { settingsName: answered.settingsName, settingsValue: answered.settingsValue };
}

/** What a request answers for `data`: the global interceptor's whole serialization. */
function respond(data: unknown): Promise<any> {
	return lastValueFrom(new TransformInterceptor().intercept({} as any, { handle: () => of(data) }));
}

/** A setting as TypeORM hands it back: a real entity the subscriber has seen. */
async function loaded(settingsName: string, settingsValue: string): Promise<IntegrationSetting> {
	const setting = Object.assign(new IntegrationSetting(), { settingsName, settingsValue });
	await new IntegrationSettingSubscriber().afterEntityLoad(setting);
	return setting;
}

/** A setting as `wrap(entity).toJSON()` answers it under MikroORM: plain, stored value included. */
async function plainRow(settingsName: string, settingsValue: string): Promise<Record<string, unknown>> {
	return { ...(await loaded(settingsName, settingsValue)) };
}

/**
 * The integration setting columns as MikroORM maps them (`settingsValue` is not `hidden` there), for a store that
 * runs MikroORM's own serializer: in-memory better-sqlite3, as the other MikroORM specs use.
 */
class MikroOrmSetting {
	id!: string;
	settingsName!: string;
	settingsValue!: string;
}

const MikroOrmSettingSchema = new EntitySchema<MikroOrmSetting>({
	class: MikroOrmSetting,
	tableName: 'spec_integration_setting',
	properties: {
		id: { type: 'string', primary: true },
		settingsName: { type: 'string' },
		settingsValue: { type: 'string' }
	}
});

describe('integration setting serialization', () => {
	describe('a loaded entity (TypeORM)', () => {
		it('never answers a stored credential, whatever name it is stored under', async () => {
			const settings = await Promise.all(CREDENTIAL_NAMES.map((name, i) => loaded(name, secretNo(i))));
			const body = await respond({ id: 'integration-1', settings });

			CREDENTIAL_NAMES.forEach((name, i) => {
				const answered = body.settings[i];
				expect(answered.settingsName).toBe(name);
				expect(answered.settingsValue).not.toBe(secretNo(i));
				expect(showsBody(secretNo(i), answered.settingsValue)).toBe(false);
				expect(answered.settingsValue).toBe('*'.repeat(secretNo(i).length - 4) + 'TAIL');
			});
			expect(JSON.stringify(body)).not.toContain('zzzz');
		});

		it('still answers the settings that are not secrets', async () => {
			const settings = await Promise.all(nonSecretSettingKeys.map((name) => loaded(name, 'true')));
			const body = await respond({ settings });

			nonSecretSettingKeys.forEach((name, i) => {
				expect(pair(body.settings[i])).toEqual({ settingsName: name, settingsValue: 'true' });
			});
		});

		it('masks a value whose name was not loaded', async () => {
			const setting = Object.assign(new IntegrationSetting(), { settingsValue: secretNo(1) });
			await new IntegrationSettingSubscriber().afterEntityLoad(setting);
			const body = await respond(setting);

			expect(showsBody(secretNo(1), body.settingsValue)).toBe(false);
		});
	});

	describe('a plain row (MikroORM: wrap(entity).toJSON())', () => {
		it('CONTROL: class-transformer alone answers the stored credential of a plain row', async () => {
			const row = await plainRow('access_token', secretNo(2));
			expect((instanceToPlain(row) as any).settingsValue).toBe(secretNo(2));
		});

		it('never answers a stored credential, at any depth of the response', async () => {
			const rows = await Promise.all(CREDENTIAL_NAMES.map((name, i) => plainRow(name, secretNo(i))));
			const body = await respond({ items: [{ id: 'integration-1', integration: { id: 'i' }, settings: rows }] });

			CREDENTIAL_NAMES.forEach((name, i) => {
				const answered = body.items[0].settings[i];
				expect(answered.settingsName).toBe(name);
				expect(showsBody(secretNo(i), answered.settingsValue)).toBe(false);
				expect(answered).not.toHaveProperty('wrapSecretKey');
				expect(answered).not.toHaveProperty('wrapSecretValue');
			});
			expect(JSON.stringify(body)).not.toContain('zzzz');
		});

		it('answers a plain row exactly as the entity path does', async () => {
			for (const [name, value] of [
				['access_token', secretNo(3)],
				['client_secret', 'short'],
				['isEnabled', 'true'],
				['installation_id', '12345678']
			]) {
				const fromEntity = await respond(await loaded(name, value));
				const fromRow = await respond(await plainRow(name, value));
				expect(pair(fromRow)).toEqual(pair(fromEntity));
				expect(fromRow).not.toHaveProperty('wrapSecretValue');
			}
		});

		it('masks a plain row without a name, and leaves non-string values alone', async () => {
			const unnamed: Record<string, unknown> = { settingsValue: secretNo(4) };
			const empty: Record<string, unknown> = { settingsName: 'access_token', settingsValue: null };
			scrubIntegrationSettingSecret(unnamed);
			scrubIntegrationSettingSecret(empty);

			expect(showsBody(secretNo(4), unnamed.settingsValue)).toBe(false);
			expect(empty.settingsValue).toBeNull();
		});

		it('leaves objects that are not settings untouched', async () => {
			const body = await respond({ name: 'GitHub', value: secretNo(5), settings: [] });
			expect(body).toEqual({ name: 'GitHub', value: secretNo(5), settings: [] });
		});
	});

	describe("a row MikroORM's own serializer answers (wrap(entity).toJSON())", () => {
		let orm: MikroORM;

		beforeAll(async () => {
			orm = await MikroORM.init({
				driver: BetterSqliteDriver,
				dbName: ':memory:',
				entities: [MikroOrmSettingSchema],
				allowGlobalContext: true,
				discovery: { warnWhenNoEntities: false }
			});
			await orm.getSchemaGenerator().createSchema();
			const em = orm.em.fork();
			CREDENTIAL_NAMES.forEach((settingsName, i) =>
				em.create(MikroOrmSetting, { id: `setting-${i}`, settingsName, settingsValue: secretNo(i) })
			);
			nonSecretSettingKeys.forEach((settingsName, i) =>
				em.create(MikroOrmSetting, { id: `public-${i}`, settingsName, settingsValue: 'true' })
			);
			await em.flush();
		});

		afterAll(async () => {
			await orm?.close(true);
		});

		/** Every stored setting, loaded, seen by the subscriber, and serialized as `CrudService.serialize()` does. */
		async function serializedRows(): Promise<Record<string, unknown>[]> {
			const rows = await orm.em.fork().find(MikroOrmSetting, {});
			for (const row of rows) {
				await new IntegrationSettingSubscriber().afterEntityLoad(row as unknown as IntegrationSetting);
			}
			return rows.map((row) => wrap(row).toJSON() as Record<string, unknown>);
		}

		it('CONTROL: the serializer itself answers the stored credential', async () => {
			const serialized = await serializedRows();
			const accessToken = serialized.find((row) => row.settingsName === 'access_token');

			expect(accessToken?.settingsValue).toBe(secretNo(CREDENTIAL_NAMES.indexOf('access_token')));
		});

		it('never answers a stored credential once the response walk has run', async () => {
			const body = await respond({ items: [{ id: 'integration-1', settings: await serializedRows() }] });
			const answered = new Map<string, Record<string, unknown>>(
				body.items[0].settings.map((row: Record<string, unknown>) => [row.settingsName, row])
			);

			CREDENTIAL_NAMES.forEach((name, i) => {
				expect(answered.has(name)).toBe(true);
				expect(showsBody(secretNo(i), answered.get(name)?.settingsValue)).toBe(false);
				expect(answered.get(name)).not.toHaveProperty('wrapSecretValue');
			});
			nonSecretSettingKeys.forEach((name) => {
				expect(answered.get(name)?.settingsValue).toBe('true');
			});
			expect(JSON.stringify(body)).not.toContain('zzzz');
		});
	});
});
