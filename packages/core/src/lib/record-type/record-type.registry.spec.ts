import { Provider } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
	BaseEntityEnum,
	IRecordType,
	IRecordTypeSource,
	PermissionsEnum,
	RecordTypeOriginEnum,
	RecordTypeScopeEnum
} from '@gauzy/contracts';
import { OrganizationContactCommentAccessPolicy } from '../organization-contact/organization-contact-comment-access.policy';
import { TaskCommentAccessPolicy } from '../tasks/task-comment-access.policy';
import { organizationReadScope } from './record-access';
import { IRecordListSource } from './record-list-source';
import {
	RECORD_TYPE_SOURCE,
	RecordTypeDeclaration,
	RecordTypeRegistry,
	isRegisteredRecordTypeKey,
	recordTypeSettingDeclaration,
	recordTypeSettingName,
	registerRecordListSources,
	registerRecordTypes
} from './record-type.registry';

// The policies read their records through these services; loading the real ones would pull in the whole entity graph.
jest.mock('../organization-contact/organization-contact.service', () => ({ OrganizationContactService: class {} }));
jest.mock('../tasks/task.service', () => ({ TaskService: class {} }));

const TENANT_ID = '3f2a9c1e-7b4d-4e8a-9c2f-1a2b3c4d5e6f';

/** A plugin's record type, under a key nothing else declares. */
function pluginType(key: string): RecordTypeDeclaration {
	return {
		key,
		entity: key,
		labels: { singular: 'Purchase order', plural: 'Purchase orders' },
		scope: RecordTypeScopeEnum.ORGANIZATION,
		permissions: { view: ['PURCHASE_ORDERS_VIEW'], edit: ['PURCHASE_ORDERS_EDIT'] },
		apiPath: '/purchase-orders'
	};
}

/** A tenant's own record type, as a source answers it. */
const VEHICLE: IRecordType = {
	key: 'custom:vehicle',
	origin: RecordTypeOriginEnum.CUSTOM,
	labels: { singular: 'Vehicle', plural: 'Vehicles' },
	scope: RecordTypeScopeEnum.ORGANIZATION,
	permissions: { view: [], edit: [] }
};

/** The registry of an application, with a source bound to the token when one is given. */
async function registryOf(source?: IRecordTypeSource): Promise<RecordTypeRegistry> {
	const providers: Provider[] = [RecordTypeRegistry];
	if (source) {
		providers.push({ provide: RECORD_TYPE_SOURCE, useValue: source });
	}
	const moduleRef = await Test.createTestingModule({ providers }).compile();
	return moduleRef.get(RecordTypeRegistry);
}

describe('RecordTypeRegistry', () => {
	describe('the code declarations', () => {
		it('lists the core record types, each keyed by its BaseEntityEnum value', () => {
			const coreTypes = new RecordTypeRegistry()
				.list()
				.filter((type) => type.origin === RecordTypeOriginEnum.CORE);
			const enumValues: string[] = Object.values(BaseEntityEnum);

			expect(coreTypes.map((type) => type.key)).toEqual(
				expect.arrayContaining([
					BaseEntityEnum.Employee,
					BaseEntityEnum.Candidate,
					BaseEntityEnum.OrganizationContact,
					BaseEntityEnum.OrganizationProject,
					BaseEntityEnum.Task,
					BaseEntityEnum.OrganizationTeam,
					BaseEntityEnum.Invoice,
					BaseEntityEnum.Payment,
					BaseEntityEnum.Expense,
					BaseEntityEnum.Income,
					BaseEntityEnum.OrganizationVendor,
					BaseEntityEnum.Product,
					BaseEntityEnum.Equipment,
					BaseEntityEnum.Goal
				])
			);
			expect(coreTypes.every((type) => enumValues.includes(type.key))).toBe(true);
		});

		it('records a plugin type as a plugin type', () => {
			registerRecordTypes([pluginType('PurchaseOrder')]);

			expect(new RecordTypeRegistry().get('PurchaseOrder')).toEqual({
				...pluginType('PurchaseOrder'),
				origin: RecordTypeOriginEnum.PLUGIN
			});
			expect(isRegisteredRecordTypeKey('PurchaseOrder')).toBe(true);
		});

		it('refuses a key core already declares, and keeps the core entry', () => {
			expect(() => registerRecordTypes([pluginType(BaseEntityEnum.Task)])).toThrow(
				'Record type "Task" is declared twice'
			);
			expect(new RecordTypeRegistry().get(BaseEntityEnum.Task)?.origin).toBe(RecordTypeOriginEnum.CORE);
		});

		it('refuses a key another plugin already declares, and keeps the first entry', () => {
			registerRecordTypes([pluginType('SalesOrder')]);
			const second = { ...pluginType('SalesOrder'), apiPath: '/orders' };

			expect(() => registerRecordTypes([second])).toThrow('Record type "SalesOrder" is declared twice');
			expect(new RecordTypeRegistry().get('SalesOrder')?.apiPath).toBe('/purchase-orders');
		});

		it.each([['custom:vehicle'], ['purchaseOrder'], ['Purchase order'], [''], ['P'.repeat(65)]])(
			'refuses "%s", which is not a key code may declare',
			(key) => {
				expect(() => registerRecordTypes([pluginType(key)])).toThrow('is not a record type key');
				expect(isRegisteredRecordTypeKey(key)).toBe(false);
			}
		);

		it('knows no key that nothing declares', () => {
			expect(isRegisteredRecordTypeKey('Vehicle')).toBe(false);
			expect(isRegisteredRecordTypeKey(undefined)).toBe(false);
			expect(new RecordTypeRegistry().has('Vehicle')).toBe(false);
		});
	});

	describe('list sources', () => {
		/** A plugin type that names a query schema, under a key nothing else declares. */
		function listedType(key: string): RecordTypeDeclaration {
			return { ...pluginType(key), querySchema: 'purchaseOrder' };
		}

		/** The list source of a plugin type, read in the reader's tenant. */
		function listSource(recordType: string): IRecordListSource {
			return {
				recordType,
				titleField: 'number',
				events: ['procurement.purchase_order.updated'],
				readScope: organizationReadScope(['PURCHASE_ORDERS_VIEW'])
			};
		}

		it('answers the list source a plugin registers for its type', () => {
			registerRecordTypes([listedType('ListedOrder')]);
			const source = listSource('ListedOrder');
			registerRecordListSources([source]);

			expect(new RecordTypeRegistry().listSource('ListedOrder')).toBe(source);
		});

		it('refuses a list source that states no read scope, and keeps the type without a list', () => {
			registerRecordTypes([listedType('UnscopedOrder')]);
			const unscoped = { ...listSource('UnscopedOrder'), readScope: undefined } as unknown as IRecordListSource;

			expect(() => registerRecordListSources([unscoped])).toThrow(
				'The list source of "UnscopedOrder" states no read scope'
			);
			expect(new RecordTypeRegistry().listSource('UnscopedOrder')).toBeUndefined();
		});

		it('refuses a list source of a type nothing declares', () => {
			expect(() => registerRecordListSources([listSource('GhostOrder')])).toThrow(
				'Record type "GhostOrder" is not declared'
			);
		});

		it('refuses a list source of a type that names no query schema', () => {
			registerRecordTypes([pluginType('PlainOrder')]);

			expect(() => registerRecordListSources([listSource('PlainOrder')])).toThrow(
				'Record type "PlainOrder" names no query schema'
			);
		});

		it('refuses a second list source of a type, and keeps the first', () => {
			registerRecordTypes([listedType('TwiceListedOrder')]);
			const first = listSource('TwiceListedOrder');
			registerRecordListSources([first]);

			expect(() => registerRecordListSources([listSource('TwiceListedOrder')])).toThrow(
				'Record type "TwiceListedOrder" has two list sources'
			);
			expect(new RecordTypeRegistry().listSource('TwiceListedOrder')).toBe(first);
		});

		it('answers no list source for a type without one', () => {
			expect(new RecordTypeRegistry().listSource(BaseEntityEnum.Payment)).toBeUndefined();
		});
	});

	describe('resolve', () => {
		it('answers a type declared in code, and nothing else, when no source is bound', async () => {
			const registry = await registryOf();

			expect((await registry.resolve(TENANT_ID, BaseEntityEnum.OrganizationContact))?.key).toBe(
				BaseEntityEnum.OrganizationContact
			);
			expect(await registry.resolve(TENANT_ID, 'custom:vehicle')).toBeUndefined();
		});

		it('asks the bound source, with the tenant, for a key no code declares', async () => {
			const resolve = jest.fn().mockResolvedValue(VEHICLE);
			const registry = await registryOf({ resolve });

			expect(await registry.resolve(TENANT_ID, 'custom:vehicle')).toBe(VEHICLE);
			expect(resolve).toHaveBeenCalledWith(TENANT_ID, 'custom:vehicle');
		});

		it('never asks the source for a key declared in code', async () => {
			const resolve = jest.fn().mockResolvedValue(VEHICLE);
			const registry = await registryOf({ resolve });

			expect((await registry.resolve(TENANT_ID, BaseEntityEnum.Task))?.origin).toBe(RecordTypeOriginEnum.CORE);
			expect(resolve).not.toHaveBeenCalled();
		});

		it('answers nothing when the source does not know the key', async () => {
			const registry = await registryOf({ resolve: jest.fn().mockResolvedValue(null) });

			expect(await registry.resolve(TENANT_ID, 'custom:boat')).toBeUndefined();
		});
	});

	describe('permissions', () => {
		it('gives contacts the permissions of their comment access policy', () => {
			const policy = new OrganizationContactCommentAccessPolicy({} as never);
			const contact = new RecordTypeRegistry().get(BaseEntityEnum.OrganizationContact);

			expect(contact?.permissions.view).toEqual(policy.readPermissions);
			expect(contact?.permissions.edit).toEqual(policy.writePermissions);
		});

		it('gives tasks the read permissions of their comment rule, and the edit permissions of the task update', () => {
			const policy = new TaskCommentAccessPolicy({} as never);
			const task = new RecordTypeRegistry().get(BaseEntityEnum.Task);

			expect(task?.permissions.view).toEqual(policy.readPermissions);
			expect(task?.permissions.edit).toEqual([PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_TASK_EDIT]);
		});
	});

	describe('the recordType.<key> setting family', () => {
		it('names one setting per record type', () => {
			expect(recordTypeSettingName(BaseEntityEnum.OrganizationContact)).toBe('recordType.OrganizationContact');
		});

		it('declares it as a JSON object resolved per organization, empty by default', () => {
			const contact = new RecordTypeRegistry().get(BaseEntityEnum.OrganizationContact) as IRecordType;

			expect(recordTypeSettingDeclaration(contact)).toEqual({
				key: 'recordType.OrganizationContact',
				type: 'json',
				default: {},
				scope: 'ORGANIZATION',
				description: 'Settings of the Contacts record type.'
			});
		});

		it('declares the setting of every record type declared in code', () => {
			const registry = new RecordTypeRegistry();

			expect(registry.settingDeclarations().map((declaration) => declaration.key)).toEqual(
				registry.list().map((type) => recordTypeSettingName(type.key))
			);
		});
	});
});
