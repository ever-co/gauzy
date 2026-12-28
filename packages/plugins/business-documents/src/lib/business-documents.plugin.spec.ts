// The core barrel boots the whole application graph; these are the parts of it the plugin reaches. No row is written
// here, so the platform's own entities are plain classes.
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'),
	...jest.requireActual('@gauzy/core/src/lib/core/decorators/entity'),
	...jest.requireActual('@gauzy/core/src/lib/shared/pipes/column-decimal-string-transformer.pipe'),
	...jest.requireActual('@gauzy/core/src/lib/shared/pipes/column-numeric-transformer.pipe'),
	ActivityLog: class {},
	MikroOrmBaseEntityRepository: class {},
	RequestContext: class {},
	TenantOrganizationBaseEntity: class {}
}));

import 'reflect-metadata';
import type { Provider } from '@nestjs/common';
import { GLOBAL_MODULE_METADATA, GUARDS_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { FEATURE_METADATA } from '@gauzy/constants';
import { featureFlagsOf } from '@gauzy/common';
import {
	getEntitiesFromPlugins,
	getFeaturesFromPlugins,
	getSettingsFromPlugins,
	getSubscribersFromPlugins
} from '@gauzy/plugin';
import { getMetadataArgsStorage } from 'typeorm';
import { BusinessDocumentsModule } from './business-documents.module';
import { BusinessDocumentsPlugin } from './business-documents.plugin';
import { BusinessDocumentsFeatures } from './business-documents.features';
import { BUSINESS_DOCUMENTS_SETTING_DEFAULTS, BusinessDocumentsSetting } from './business-documents.settings';
import { BUSINESS_DOCUMENTS_ENTITIES } from './entities';
import { DocumentHistoryReader } from './history/document-history.reader';
import { DocumentHistoryWriter } from './history/document-history.writer';
import { BusinessDocumentIndexService } from './index/business-document-index.service';
import { FiscalLabelService } from './numbering/fiscal-label';
import { BusinessDocumentTypeRegistry } from './registry/business-document-type.registry';

type ControllerClass = { name: string; prototype: object };

/** The controllers the engine's module registers. */
function moduleControllers(): ControllerClass[] {
	const controllers: ControllerClass[] | undefined = Reflect.getMetadata(
		MODULE_METADATA.CONTROLLERS,
		BusinessDocumentsModule
	);
	return controllers ?? [];
}

/** The route handlers a controller declares, read off its prototype. */
function routeHandlers(controller: ControllerClass): object[] {
	const names = Object.getOwnPropertyNames(controller.prototype).filter((name) => name !== 'constructor');
	const members: unknown[] = names.map((name) => Reflect.get(controller.prototype, name));
	const methods = members.filter((member): member is object => typeof member === 'function');
	return methods.filter((method) => Reflect.hasMetadata('path', method));
}

/** The codes a handler is gated on: its own, else its class's, as the platform guard reads them. */
function gatingCodes(controller: ControllerClass, handler: object): string[] {
	const onHandler = featureFlagsOf(Reflect.getMetadata(FEATURE_METADATA, handler));
	if (onHandler.length > 0) {
		return onHandler;
	}
	return featureFlagsOf(Reflect.getMetadata(FEATURE_METADATA, controller));
}

function guardNames(target: object): string[] {
	const guards: Array<{ name: string }> | undefined = Reflect.getMetadata(GUARDS_METADATA, target);
	return (guards ?? []).map((guard) => guard.name);
}

describe('BusinessDocumentsPlugin', () => {
	it('contributes its flag, off for every tenant', () => {
		expect(getFeaturesFromPlugins([BusinessDocumentsPlugin])).toEqual([
			expect.objectContaining({ code: 'FEATURE_BUSINESS_DOCUMENTS', defaultEnabled: false })
		]);
		expect(BusinessDocumentsFeatures.BUSINESS_DOCUMENTS).toBe('FEATURE_BUSINESS_DOCUMENTS');
	});

	it('declares its organization settings with the defaults that keep every type as its owner has it', () => {
		const settings = getSettingsFromPlugins([BusinessDocumentsPlugin]);

		expect(settings.map((setting) => [setting.key, setting.scope, setting.default])).toEqual([
			[BusinessDocumentsSetting.CHANGE_SET_EXPIRY_DAYS, 'ORGANIZATION', 7],
			[BusinessDocumentsSetting.PRICE_TOLERANCE_ACTION, 'ORGANIZATION', 'WARN'],
			[BusinessDocumentsSetting.PRICE_TOLERANCE_PERCENT, 'ORGANIZATION', 0],
			[BusinessDocumentsSetting.SERIES_PICK_TYPES, 'ORGANIZATION', []],
			[BusinessDocumentsSetting.TYPE_POLICIES, 'ORGANIZATION', {}]
		]);
		expect(BUSINESS_DOCUMENTS_SETTING_DEFAULTS.typePolicies).toEqual({});
	});

	it('answers 404 on every route it registers while the flag is off: each is gated by the flag and the feature guard', () => {
		for (const controller of moduleControllers()) {
			const classGuards = guardNames(controller);
			for (const handler of routeHandlers(controller)) {
				const guards = [...classGuards, ...guardNames(handler)];
				expect({ controller: controller.name, guarded: guards.includes('FeatureFlagGuard') }).toEqual({
					controller: controller.name,
					guarded: true
				});
				expect(gatingCodes(controller, handler)).toContain(BusinessDocumentsFeatures.BUSINESS_DOCUMENTS);
			}
		}
	});

	it('gives both ORMs its twelve tables, and no other', () => {
		const entities = getEntitiesFromPlugins([BusinessDocumentsPlugin]);

		expect(entities).toEqual([...BUSINESS_DOCUMENTS_ENTITIES]);
		const tables = getMetadataArgsStorage().tables.filter(({ target }) => entities.includes(target as never));
		expect(tables.map((table) => table.name).sort()).toEqual([
			'business_document',
			'business_document_bulk_item',
			'business_document_change_set',
			'business_document_line',
			'business_document_line_rollup',
			'business_document_link',
			'business_document_number',
			'business_document_recurrence',
			'business_document_recurrence_run',
			'business_document_series',
			'business_document_tolerance',
			'business_document_totals'
		]);
	});

	it("leaves the owners' numbering and statuses alone: no subscriber, nothing global, only the registry shared", () => {
		expect(getSubscribersFromPlugins([BusinessDocumentsPlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, BusinessDocumentsModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, BusinessDocumentsModule)).toEqual([
			BusinessDocumentTypeRegistry,
			FiscalLabelService,
			BusinessDocumentIndexService,
			DocumentHistoryWriter,
			DocumentHistoryReader
		]);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, BusinessDocumentsModule)).toEqual([
			BusinessDocumentTypeRegistry
		]);
	});

	it('starts with no document type and no fiscal calendar bound', async () => {
		// The module's own providers, without the repositories that need an open database.
		const providers: Provider[] = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, BusinessDocumentsModule);
		const application = await Test.createTestingModule({ providers }).compile();

		expect(application.get(BusinessDocumentTypeRegistry).list()).toEqual([]);
		expect(application.get(DocumentHistoryReader)).toBeInstanceOf(DocumentHistoryReader);
		await application.close();
	});
});
