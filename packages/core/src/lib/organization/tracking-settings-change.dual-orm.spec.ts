import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * What a save of an organization's tracking settings leaves behind, on a real SQLite database, with each ORM: the
 * activity log row (who, before, after) and the outbox row, written by the update handler with the real organization,
 * activity log, feature and outbox services and the platform's own entity subscribers.
 */

const TIMEOUT = 10 * 60 * 1000;

const TENANT = '17170000-0000-4000-8000-000000000001';
/** The time tracking controls are on for this one only. */
const ORGANIZATION = '17170000-0000-4000-8000-000000000002';
const ORGANIZATION_WITHOUT_CONTROLS = '17170000-0000-4000-8000-000000000003';
/** Someone who may edit organizations, signed in to the first one, with no tenant admin role and no employee record. */
const EDITOR = '17170000-0000-4000-8000-000000000004';
const FEATURE = '17170000-0000-4000-8000-000000000005';

interface ILogRow {
	entityId: string;
	tenantId: string;
	organizationId: string;
	employeeId: string | null;
	updatedFields: string;
	previousValues: string;
	updatedValues: string;
	data: string | null;
}

interface IOutboxRow {
	eventName: string;
	aggregateId: string;
	tenantId: string;
	organizationId: string;
	payload: string;
}

interface IMeasured {
	/** The rows one save that changes a control and another setting left. */
	changed: { log: ILogRow[]; outbox: IOutboxRow[] };
	/** How many rows there are after the same values were saved again. */
	afterSameValues: { log: number; outbox: number };
	/** The rows of the other organization, whose controls are off. */
	otherOrganization: { log: ILogRow[]; outbox: IOutboxRow[] };
	/** The feature toggles the settings page reads with each organization: its own only. */
	togglesOf: { first: unknown[]; other: unknown[] };
	/** The settings as the database holds them. */
	stored: { allowWebTimer: number; requireProject: number; screenshotFrequency: number };
}

async function measure(orm: 'mikro-orm' | 'typeorm'): Promise<IMeasured> {
	const previous = { DB_ORM: process.env.DB_ORM, DB_TYPE: process.env.DB_TYPE };
	process.env.DB_ORM = orm;
	process.env.DB_TYPE = 'better-sqlite3';
	const file = path.join(os.tmpdir(), `gauzy-tracking-settings-${orm}-${process.pid}-${Date.now()}.sqlite3`);
	const measured = {} as IMeasured;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	let dataSource: any;

	try {
		await jest.isolateModulesAsync(async () => {
			const { coreEntities } = require('../core/entities');
			const { coreSubscribers } = require('../core/entities/subscribers');
			const { dbMikroOrmConnectionConfig } = require('@gauzy/config');
			const { FeatureEnum } = require('@gauzy/contracts');
			const { DataSource } = require('typeorm');
			const { MikroORM } = require('@mikro-orm/core');
			const { RequestContext } = require('../core/context');
			const { ActivityLog } = require('../activity-log/activity-log.entity');
			const { ActivityLogService } = require('../activity-log/activity-log.service');
			const {
				TypeOrmActivityLogRepository
			} = require('../activity-log/repository/type-orm-activity-log.repository');
			const {
				MikroOrmActivityLogRepository
			} = require('../activity-log/repository/mikro-orm-activity-log.repository');
			const { EventDelivery } = require('../event-outbox/event-delivery.entity');
			const { EventOutbox } = require('../event-outbox/event-outbox.entity');
			const { EventOutboxService } = require('../event-outbox/event-outbox.service');
			const {
				TypeOrmEventDeliveryRepository
			} = require('../event-outbox/repository/type-orm-event-delivery.repository');
			const {
				TypeOrmEventOutboxRepository
			} = require('../event-outbox/repository/type-orm-event-outbox.repository');
			const { Feature } = require('../feature/feature.entity');
			const { FeatureOrganization } = require('../feature/feature-organization.entity');
			const { FeatureService } = require('../feature/feature.service');
			const {
				TypeOrmFeatureOrganizationRepository
			} = require('../feature/repository/type-orm-feature-organization.repository');
			const { TypeOrmFeatureRepository } = require('../feature/repository/type-orm-feature.repository');
			const { OrganizationUpdateCommand } = require('./commands');
			const { OrganizationUpdateHandler } = require('./commands/handlers/organization.update.handler');
			const { Organization } = require('./organization.entity');
			const { OrganizationService } = require('./organization.service');
			const { MikroOrmOrganizationRepository } = require('./repository/mikro-orm-organization.repository');
			const { TypeOrmOrganizationRepository } = require('./repository/type-orm-organization.repository');
			const { TrackingSettingsChangeRecorder } = require('./tracking-settings-change');

			const editor = { id: EDITOR, tenantId: TENANT, lastOrganizationId: ORGANIZATION };
			const requestStore = new Map<string, unknown>();
			RequestContext.setClsService({
				get: (key: string) => requestStore.get(key),
				set: (key: string, value: unknown) => requestStore.set(key, value)
			});
			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
			jest.spyOn(RequestContext, 'currentUser').mockReturnValue(editor);
			jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(EDITOR);
			jest.spyOn(RequestContext, 'currentEmployeeId').mockReturnValue(null);
			jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(true);

			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: file,
				entities: coreEntities,
				subscribers: orm === 'typeorm' ? coreSubscribers : [],
				synchronize: true
			});
			await dataSource.initialize();
			await dataSource.query('PRAGMA foreign_keys = OFF');

			const insert = async (table: string, row: Record<string, unknown>) => {
				const names = Object.keys(row);
				await dataSource.query(
					`INSERT INTO "${table}" (${names.map((name) => `"${name}"`).join(', ')}) VALUES (${names
						.map(() => '?')
						.join(', ')})`,
					Object.values(row)
				);
			};
			await insert('tenant', { id: TENANT, name: 'Acme' });
			await insert('user', { id: EDITOR, tenantId: TENANT, email: 'ada@example.com' });
			for (const id of [ORGANIZATION, ORGANIZATION_WITHOUT_CONTROLS]) {
				await insert('organization', {
					id,
					tenantId: TENANT,
					name: 'Acme Studio',
					currency: 'USD',
					defaultValueDateType: 'TODAY',
					requireProject: 0,
					screenshotFrequency: 10
				});
			}
			await insert('feature', {
				id: FEATURE,
				name: 'Time tracking controls',
				code: FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS,
				link: 'time-tracking-controls'
			});
			await insert('feature_organization', {
				id: '17170000-0000-4000-8000-000000000006',
				featureId: FEATURE,
				tenantId: TENANT,
				isEnabled: 0
			});
			await insert('feature_organization', {
				id: '17170000-0000-4000-8000-000000000007',
				featureId: FEATURE,
				tenantId: TENANT,
				organizationId: ORGANIZATION,
				isEnabled: 1
			});

			const mikroOrm =
				orm === 'mikro-orm'
					? await MikroORM.init({
							...dbMikroOrmConnectionConfig,
							dbName: file,
							entities: coreEntities,
							// eslint-disable-next-line @typescript-eslint/no-explicit-any
							subscribers: coreSubscribers.map((Subscriber: any) => new Subscriber()),
							allowGlobalContext: true,
							colors: false,
							discovery: { warnWhenNoEntities: false }
						})
					: undefined;

			try {
				const repository = <T>(typeOrmRepository: new (r: unknown) => T, entity: unknown): T =>
					new typeOrmRepository(dataSource.getRepository(entity));

				const organizationService = (em: unknown) =>
					new OrganizationService(
						repository(TypeOrmOrganizationRepository, Organization),
						em ? new MikroOrmOrganizationRepository(em, Organization) : {}
					);
				const togglesOf = async (id: string) => {
					const { featureOrganizations } = await organizationService(mikroOrm?.em.fork()).findOneByIdString(
						id,
						{
							relations: ['featureOrganizations', 'featureOrganizations.feature']
						}
					);
					return featureOrganizations.map(
						({ isEnabled, feature }: { isEnabled: boolean; feature: { code: string } }) => ({
							code: feature.code,
							isEnabled: !!isEnabled
						})
					);
				};

				// One save, as one request: its own services over its own MikroORM context
				const save = async (id: string, input: Record<string, unknown>) => {
					const em = mikroOrm?.em.fork();
					const activityLog = new ActivityLogService(
						repository(TypeOrmActivityLogRepository, ActivityLog),
						em ? new MikroOrmActivityLogRepository(em, ActivityLog) : {},
						{ publish: () => undefined }
					);
					const handler = new OrganizationUpdateHandler(
						organizationService(em),
						activityLog,
						{ get: () => undefined },
						{ findOneOrFailByIdString: async () => ({ success: false }) },
						new TrackingSettingsChangeRecorder(
							activityLog,
							new FeatureService(
								repository(TypeOrmFeatureRepository, Feature),
								em ? em.getRepository(Feature) : {},
								repository(TypeOrmFeatureOrganizationRepository, FeatureOrganization),
								em ? em.getRepository(FeatureOrganization) : {}
							),
							new EventOutboxService(
								repository(TypeOrmEventOutboxRepository, EventOutbox),
								em ? em.getRepository(EventOutbox) : {},
								repository(TypeOrmEventDeliveryRepository, EventDelivery),
								em ? em.getRepository(EventDelivery) : {}
							),
							dataSource
						)
					);
					await handler.execute(new OrganizationUpdateCommand(id, input));
				};
				const rowsOf = async (organizationId: string) => ({
					log: await dataSource.query(`SELECT * FROM "activity_log" WHERE "organizationId" = ?`, [
						organizationId
					]),
					outbox: await dataSource.query(`SELECT * FROM "event_outbox" WHERE "organizationId" = ?`, [
						organizationId
					])
				});

				const settings = {
					timeFollowsTaskProject: false,
					allowWebTimer: false,
					measureActivityLevel: true,
					requireProject: true,
					screenshotFrequency: 10
				};
				await save(ORGANIZATION, settings);
				measured.changed = await rowsOf(ORGANIZATION);

				await save(ORGANIZATION, settings);
				const { log, outbox } = await rowsOf(ORGANIZATION);
				measured.afterSameValues = { log: log.length, outbox: outbox.length };

				await save(ORGANIZATION_WITHOUT_CONTROLS, { allowWebTimer: false });
				measured.otherOrganization = await rowsOf(ORGANIZATION_WITHOUT_CONTROLS);

				measured.togglesOf = {
					first: await togglesOf(ORGANIZATION),
					other: await togglesOf(ORGANIZATION_WITHOUT_CONTROLS)
				};

				[measured.stored] = await dataSource.query(
					`SELECT "allowWebTimer", "requireProject", "screenshotFrequency" FROM "organization" WHERE "id" = ?`,
					[ORGANIZATION]
				);
			} finally {
				await mikroOrm?.close(true);
			}
		});
	} finally {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		for (const [name, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
		jest.restoreAllMocks();
		fs.rmSync(file, { force: true });
	}

	return measured;
}

describe.each<['MikroORM' | 'TypeORM', 'mikro-orm' | 'typeorm']>([
	['TypeORM', 'typeorm'],
	['MikroORM', 'mikro-orm']
])('a saved change of the tracking settings on %s (real SQLite)', (_name, orm) => {
	let measured: IMeasured;

	beforeAll(async () => {
		measured = await measure(orm);
	}, TIMEOUT);

	it('saves the settings', () => {
		expect(measured.stored).toEqual({ allowWebTimer: 0, requireProject: 1, screenshotFrequency: 10 });
	});

	it('logs the control that changed, with who changed it and the values before and after', () => {
		expect(measured.changed.log).toHaveLength(1);
		const [row] = measured.changed.log;
		expect(row).toMatchObject({ entityId: ORGANIZATION, tenantId: TENANT, organizationId: ORGANIZATION });
		expect(JSON.parse(row.updatedFields)).toEqual(['allowWebTimer']);
		expect(JSON.parse(row.previousValues)).toEqual([{ allowWebTimer: true }]);
		expect(JSON.parse(row.updatedValues)).toEqual([{ allowWebTimer: false }]);
		// The editor has no employee record, so the entry itself has to name the account
		expect(row.employeeId).toBeNull();
		expect(JSON.parse(row.data ?? 'null')).toEqual({ changedByUserId: EDITOR });
	});

	it('writes one event that names every changed setting and holds no value', () => {
		expect(measured.changed.outbox).toHaveLength(1);
		const [row] = measured.changed.outbox;
		expect(row).toMatchObject({
			eventName: 'organization.tracking_settings.changed',
			aggregateId: ORGANIZATION,
			tenantId: TENANT,
			organizationId: ORGANIZATION
		});
		expect(JSON.parse(row.payload)).toEqual({
			tenantId: TENANT,
			organizationId: ORGANIZATION,
			changedFields: ['allowWebTimer', 'requireProject']
		});
	});

	it('writes nothing more when the same values are saved again', () => {
		expect(measured.afterSameValues).toEqual({ log: 1, outbox: 1 });
	});

	it('logs a change in another organization than the one the editor is signed in to', () => {
		expect(measured.otherOrganization.log).toHaveLength(1);
		expect(measured.otherOrganization.log[0]).toMatchObject({ entityId: ORGANIZATION_WITHOUT_CONTROLS });
	});

	it('writes no event for an organization whose controls are off', () => {
		expect(measured.otherOrganization.outbox).toEqual([]);
	});

	it('reads the feature toggles of an organization with it, as its settings page does', () => {
		expect(measured.togglesOf.first).toEqual([{ code: 'FEATURE_TIME_TRACKING_CONTROLS', isEnabled: true }]);
		expect(measured.togglesOf.other).toEqual([]);
	});
});
