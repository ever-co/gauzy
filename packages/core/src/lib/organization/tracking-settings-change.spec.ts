/**
 * This import must stay FIRST, before any import that pulls a core service (see `user.email-lookup.spec.ts` for the
 * cycle it avoids).
 */
import '../core/entities/internal';

import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { EventOutboxService } from '../event-outbox/event-outbox.service';
import { FeatureService } from '../feature/feature.service';
import {
	ORGANIZATION_TRACKING_SETTINGS_CHANGED,
	trackingSettingsChange,
	trackingSettingsChangedInput,
	TrackingSettingsChangeRecorder,
	withoutUnchangedTrackingSettings
} from './tracking-settings-change';

const TENANT = '6b1e0f2a-0000-4000-8000-00000000b001';
const ORGANIZATION = '6b1e0f2a-0000-4000-8000-00000000b002';
const ACME = { id: ORGANIZATION, name: 'Acme Studio', tenantId: TENANT };

describe('trackingSettingsChange', () => {
	it('gives the settings a save changes, with their values before and after', () => {
		const change = trackingSettingsChange(
			{ timeFollowsTaskProject: false, allowWebTimer: true, requireTask: false, inactivityTimeLimit: 10 },
			{ timeFollowsTaskProject: true, allowWebTimer: true, requireTask: true, inactivityTimeLimit: 5 }
		);

		expect(change).toEqual({
			before: { timeFollowsTaskProject: false, requireTask: false, inactivityTimeLimit: 10 },
			after: { timeFollowsTaskProject: true, requireTask: true, inactivityTimeLimit: 5 }
		});
	});

	it.each([
		['a setting the save does not carry', { allowWebTimer: true }, {}],
		['a setting carried as undefined', { allowWebTimer: true }, { allowWebTimer: undefined }],
		['a switch never set, saved as off', { randomScreenshot: null }, { randomScreenshot: false }],
		['a switch read as a number', { requireTeam: 1 }, { requireTeam: true }],
		['a number read as a string', { screenshotFrequency: '10' }, { screenshotFrequency: 10 }],
		['a number never set, saved as unset', { inactivityTimeLimit: undefined }, { inactivityTimeLimit: null }],
		['a setting no timer reads', { defaultValueDateType: 'TODAY' }, { defaultValueDateType: 'END_OF_MONTH' }]
	])('reads %s as unchanged', (_case, stored, written) => {
		expect(trackingSettingsChange(stored as never, written as never)).toEqual({ before: {}, after: {} });
	});

	it.each([
		['a switch never set, turned on', { trackOnSleep: null }, { trackOnSleep: true }],
		['a number set for the first time', { inactivityTimeLimit: null }, { inactivityTimeLimit: 0 }],
		['a number cleared', { screenshotFrequency: '10' }, { screenshotFrequency: null }]
	])('reads %s as changed', (_case, stored, written) => {
		expect(trackingSettingsChange(stored as never, written as never)).toEqual({ before: stored, after: written });
	});
});

describe('withoutUnchangedTrackingSettings', () => {
	it('leaves out the settings sent back as stored, and nothing else', () => {
		const stored = { allowWebTimer: true, requireTask: false, screenshotFrequency: '10', randomScreenshot: null };
		const written = {
			name: 'Acme Studio',
			allowWebTimer: true,
			requireTask: true,
			screenshotFrequency: 10,
			// Never stored: written, so that it reads as off from now on
			randomScreenshot: false
		};

		expect(withoutUnchangedTrackingSettings(stored as never, written)).toEqual({
			name: 'Acme Studio',
			requireTask: true,
			randomScreenshot: false
		});
	});
});

describe('trackingSettingsChangedInput', () => {
	it('carries the ids and the names of the settings, and nothing else', () => {
		const input = trackingSettingsChangedInput(ACME, ['screenshotFrequency']);

		expect(input.data).toEqual({
			tenantId: TENANT,
			organizationId: ORGANIZATION,
			changedFields: ['screenshotFrequency']
		});
		expect(JSON.stringify(input)).not.toContain(ACME.name);
	});
});

describe('TrackingSettingsChangeRecorder', () => {
	const previousOrm = process.env.DB_ORM;

	let activityLogService: { create: jest.Mock };
	let featureService: { isFeatureEnabledIn: jest.Mock };
	/** The managers an outbox row was appended through, with the row. */
	let appended: Array<[string, { name: string }]>;
	let outbox: Record<string, unknown>;
	let dataSource: unknown;

	beforeEach(() => {
		activityLogService = { create: jest.fn().mockResolvedValue({}) };
		featureService = { isFeatureEnabledIn: jest.fn().mockResolvedValue(true) };
		appended = [];
		outbox = {
			append: async (manager: string, event: { name: string }) => appended.push([manager, event]),
			mikroOrmEventOutboxRepository: {
				getEntityManager: () => ({
					fork: () => ({ transactional: (work: (em: unknown) => unknown) => work('mikro-orm fork') })
				})
			}
		};
		dataSource = { manager: { transaction: (work: (manager: unknown) => unknown) => work('typeorm transaction') } };
		jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
	});

	afterEach(() => {
		if (previousOrm === undefined) {
			delete process.env.DB_ORM;
		} else {
			process.env.DB_ORM = previousOrm;
		}
		jest.restoreAllMocks();
	});

	/** The recorder as Nest builds it. */
	const recorder = async (): Promise<TrackingSettingsChangeRecorder> => {
		const module = await Test.createTestingModule({
			providers: [
				TrackingSettingsChangeRecorder,
				{ provide: ActivityLogService, useValue: activityLogService },
				{ provide: FeatureService, useValue: featureService },
				{ provide: EventOutboxService, useValue: outbox },
				{ provide: DataSource, useValue: dataSource }
			]
		}).compile();
		return module.get(TrackingSettingsChangeRecorder);
	};

	it.each([
		['typeorm', 'typeorm transaction'],
		['mikro-orm', 'mikro-orm fork']
	])('appends the event in a transaction of its own with %s', async (orm, manager) => {
		process.env.DB_ORM = orm;

		await (await recorder()).record(ACME, { before: { requireTeam: false }, after: { requireTeam: true } });

		expect(appended).toEqual([
			[manager, expect.objectContaining({ name: ORGANIZATION_TRACKING_SETTINGS_CHANGED })]
		]);
	});

	it('appends the event and adds no log entry for a setting that is not one of the three controls', async () => {
		await (await recorder()).record(ACME, { before: { requireTeam: false }, after: { requireTeam: true } });

		expect(activityLogService.create).not.toHaveBeenCalled();
		expect(appended).toHaveLength(1);
	});

	it('reads and writes nothing when nothing changed', async () => {
		await (await recorder()).record(ACME, { before: {}, after: {} });

		expect(featureService.isFeatureEnabledIn).not.toHaveBeenCalled();
		expect(activityLogService.create).not.toHaveBeenCalled();
		expect(appended).toEqual([]);
	});

	it('keeps the record of a changed control while the feature is off, and appends no event', async () => {
		featureService.isFeatureEnabledIn.mockResolvedValue(false);

		await (await recorder()).record(ACME, { before: { allowWebTimer: true }, after: { allowWebTimer: false } });

		expect(activityLogService.create).toHaveBeenCalledTimes(1);
		expect(appended).toEqual([]);
	});

	it('logs a feature that cannot be read, and appends no event', async () => {
		featureService.isFeatureEnabledIn.mockRejectedValue(new Error('no answer'));

		await expect(
			(await recorder()).record(ACME, { before: { requireTeam: false }, after: { requireTeam: true } })
		).resolves.toBeUndefined();

		expect(appended).toEqual([]);
		expect(Logger.prototype.error).toHaveBeenCalledWith(expect.stringContaining('no answer'));
	});
});
