// The core barrel boots the whole application graph; the plugin reaches only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import 'reflect-metadata';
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
import { BusinessDocumentsModule } from './business-documents.module';
import { BusinessDocumentsPlugin } from './business-documents.plugin';
import { BusinessDocumentsFeatures } from './business-documents.features';
import { BUSINESS_DOCUMENTS_SETTING_DEFAULTS, BusinessDocumentsSetting } from './business-documents.settings';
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

	it("leaves the owners' numbering and statuses alone: no table, no subscriber, nothing global, only the registry shared", () => {
		expect(getEntitiesFromPlugins([BusinessDocumentsPlugin])).toEqual([]);
		expect(getSubscribersFromPlugins([BusinessDocumentsPlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, BusinessDocumentsModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, BusinessDocumentsModule)).toEqual([
			BusinessDocumentTypeRegistry,
			FiscalLabelService
		]);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, BusinessDocumentsModule)).toEqual([
			BusinessDocumentTypeRegistry
		]);
	});

	it('gives another module its registry, with no document type and no fiscal calendar bound', async () => {
		const application = await Test.createTestingModule({ imports: [BusinessDocumentsModule] }).compile();

		expect(application.get(BusinessDocumentTypeRegistry).list()).toEqual([]);
		await application.close();
	});
});
