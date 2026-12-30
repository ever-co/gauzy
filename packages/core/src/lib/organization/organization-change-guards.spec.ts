/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or controller (see
 * `user.email-lookup.spec.ts` for the cycle it avoids).
 */
import '../core/entities/internal';

import { Logger, Provider, UnprocessableEntityException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CurrenciesEnum, IOrganization, IOrganizationUpdateInput } from '@gauzy/contracts';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { ContactService } from '../contact/contact.service';
import { TenantAwareCrudService } from '../core/crud';
import { asTenantUser, createTenantFixture } from '../core/testing/tenant-isolation/tenant-isolation.fixtures';
import { OrganizationUpdateHandler } from './commands/handlers/organization.update.handler';
import { OrganizationUpdateCommand } from './commands/organization.update.command';
import {
	IOrganizationChangeGuard,
	IOrganizationChangeRefusal,
	notifyOrganizationUpdated,
	ORGANIZATION_CHANGE_GUARDS,
	ORGANIZATION_CHANGE_REFUSED,
	OrganizationChangeGuards,
	organizationChangeGuardsOf,
	OrganizationDeletionKind,
	refuseOrganizationDeletion,
	refuseOrganizationUpdate
} from './organization-change-guards';
import { hideOrganization } from './organization-deletion';
import { Organization } from './organization.entity';
import { OrganizationService } from './organization.service';
import { MikroOrmOrganizationRepository } from './repository/mikro-orm-organization.repository';
import { TypeOrmOrganizationRepository } from './repository/type-orm-organization.repository';
import { TrackingSettingsChangeRecorder } from './tracking-settings-change';

jest.mock('./organization-deletion', () => ({
	...jest.requireActual('./organization-deletion'),
	hideOrganization: jest.fn()
}));

/**
 * The guard slot of organization updates and deletions: the packages bound to `ORGANIZATION_CHANGE_GUARDS` are asked
 * before anything is written and their refusals answer 422; with nothing bound, nothing is asked or read.
 */
const TENANT = 'tenant-acme';
const PARIS = '6b1e0f2a-0000-4000-8000-00000000a001';

const CURRENCY_LOCKED: IOrganizationChangeRefusal = {
	code: 'ORG_CURRENCY_LOCKED',
	message: 'Acme Paris has 12 journals, so its currency cannot change.',
	details: { journals: 12 }
};
const CHILDREN_REMAIN: IOrganizationChangeRefusal = {
	code: 'ORG_GROUP_HAS_CHILDREN',
	message: 'Acme Paris still has 2 organizations under it.',
	details: { children: 2 }
};

/** A guard whose every step is a mock answering nothing. */
const guard = (steps: Partial<Record<keyof IOrganizationChangeGuard, jest.Mock>> = {}) => ({
	beforeUpdate: jest.fn().mockResolvedValue(undefined),
	afterUpdate: jest.fn().mockResolvedValue(undefined),
	beforeDelete: jest.fn().mockResolvedValue(undefined),
	...steps
});

const refusing = (refusal: IOrganizationChangeRefusal) => jest.fn().mockResolvedValue(refusal);

/** The 422 a call answered. */
const refusalOf = async (call: Promise<unknown>) => {
	const error: unknown = await call.catch((caught: unknown) => caught);
	expect(error).toBeInstanceOf(UnprocessableEntityException);
	const refusal = error as UnprocessableEntityException;
	expect(refusal.getStatus()).toBe(422);
	return refusal.getResponse();
};

describe('ORGANIZATION_CHANGE_GUARDS', () => {
	const paris = { id: PARIS, tenantId: TENANT, name: 'Acme Paris' } as IOrganization;

	afterEach(() => jest.restoreAllMocks());

	it('takes one guard or a list of them, and none when nothing is bound', () => {
		const first = guard();
		const second = guard();

		expect(organizationChangeGuardsOf(undefined)).toEqual([]);
		expect(organizationChangeGuardsOf(first)).toEqual([first]);
		expect(organizationChangeGuardsOf([first, second])).toEqual([first, second]);
	});

	it('asks nothing and reads nothing when no guard is bound', async () => {
		const read = jest.fn();

		await expect(
			refuseOrganizationUpdate(undefined, paris, { name: 'Acme' } as IOrganizationUpdateInput)
		).resolves.toBeUndefined();
		await expect(notifyOrganizationUpdated(undefined, paris, read)).resolves.toBeUndefined();
		await expect(
			refuseOrganizationDeletion(undefined, read, OrganizationDeletionKind.SOFT)
		).resolves.toBeUndefined();
		expect(read).not.toHaveBeenCalled();
	});

	it('refuses with 422 and what every refusing guard answered', async () => {
		const accounting = guard({ beforeUpdate: refusing(CURRENCY_LOCKED) });
		const indifferent = guard();
		const tree = guard({ beforeUpdate: refusing(CHILDREN_REMAIN) });
		const changes = { currency: CurrenciesEnum.USD } as IOrganizationUpdateInput;

		const response = await refusalOf(refuseOrganizationUpdate([accounting, indifferent, tree], paris, changes));

		expect(response).toEqual({
			message: `${CURRENCY_LOCKED.message} ${CHILDREN_REMAIN.message}`,
			code: ORGANIZATION_CHANGE_REFUSED,
			refusals: [CURRENCY_LOCKED, CHILDREN_REMAIN]
		});
		expect(indifferent.beforeUpdate).toHaveBeenCalledWith(paris, changes);
	});

	it('lets a change through that no guard refuses, and skips a guard without the step', async () => {
		const deletesOnly: IOrganizationChangeGuard = { beforeDelete: jest.fn().mockResolvedValue(undefined) };

		await expect(
			refuseOrganizationUpdate([deletesOnly, guard()], paris, {} as IOrganizationUpdateInput)
		).resolves.toBeUndefined();
	});

	it('tells every listener after an update, and logs a failure instead of answering it', async () => {
		const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		const failing = guard({ afterUpdate: jest.fn().mockRejectedValue(new Error('bus down')) });
		const listening = guard();
		const after = { ...paris, name: 'Acme Paris Centre' } as IOrganization;

		await notifyOrganizationUpdated([failing, listening], paris, async () => after);

		expect(failing.afterUpdate).toHaveBeenCalledWith(paris, after);
		expect(listening.afterUpdate).toHaveBeenCalledWith(paris, after);
		expect(error).toHaveBeenCalledTimes(1);
	});

	it('asks about each organization a deletion names, with how it is deleted', async () => {
		const lyon = { id: 'org-acme-lyon', tenantId: TENANT } as IOrganization;
		const tree = guard({
			beforeDelete: jest.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(CHILDREN_REMAIN)
		});

		const response = await refusalOf(
			refuseOrganizationDeletion(tree, async () => [paris, lyon], OrganizationDeletionKind.PERMANENT)
		);

		expect(response).toMatchObject({ code: ORGANIZATION_CHANGE_REFUSED, refusals: [CHILDREN_REMAIN] });
		expect(tree.beforeDelete).toHaveBeenCalledWith(paris, OrganizationDeletionKind.PERMANENT);
		expect(tree.beforeDelete).toHaveBeenCalledWith(lyon, OrganizationDeletionKind.PERMANENT);
	});
});

describe('OrganizationService — deletions under the guards', () => {
	const stored = { id: PARIS, tenantId: TENANT, deletedAt: null };
	let transaction: jest.Mock;
	let find: jest.Mock;

	const serviceWith = (bound?: unknown): OrganizationService => {
		const service = Object.create(OrganizationService.prototype) as OrganizationService;
		Object.defineProperty(service, 'typeOrmRepository', { value: { manager: { transaction } } });
		Object.defineProperty(service, 'findOneByIdString', { value: jest.fn().mockResolvedValue(stored) });
		Object.defineProperty(service, 'find', { value: find });
		Object.defineProperty(service, 'changeGuards', { value: bound });
		return service;
	};

	beforeEach(() => {
		transaction = jest.fn((work: (manager: unknown) => Promise<unknown>) => work({}));
		find = jest.fn().mockResolvedValue([stored]);
		(hideOrganization as jest.Mock).mockReset().mockResolvedValue({});
	});

	afterEach(() => jest.restoreAllMocks());

	it('refuses a soft delete a guard refuses, and hides nothing', async () => {
		const tree = guard({ beforeDelete: refusing(CHILDREN_REMAIN) });

		const response = await refusalOf(serviceWith(tree).softRemove(PARIS));

		expect(response).toMatchObject({ code: ORGANIZATION_CHANGE_REFUSED, refusals: [CHILDREN_REMAIN] });
		expect(tree.beforeDelete).toHaveBeenCalledWith(stored, OrganizationDeletionKind.SOFT);
		expect(transaction).not.toHaveBeenCalled();
		expect(hideOrganization).not.toHaveBeenCalled();
	});

	it('soft deletes as before when the guards let it through', async () => {
		await serviceWith([guard(), guard()]).softRemove(PARIS);

		expect(hideOrganization).toHaveBeenCalledTimes(1);
	});

	it('refuses a delete for good a guard refuses, and deletes nothing', async () => {
		const base = jest.spyOn(TenantAwareCrudService.prototype, 'delete');
		const accounting = guard({ beforeDelete: refusing(CURRENCY_LOCKED) });

		await refusalOf(serviceWith(accounting).delete(PARIS));

		expect(find).toHaveBeenCalledWith({ where: { id: PARIS }, withDeleted: true });
		expect(accounting.beforeDelete).toHaveBeenCalledWith(stored, OrganizationDeletionKind.PERMANENT);
		expect(base).not.toHaveBeenCalled();
	});

	it('deletes for good as before, without reading the organization, when no guard is bound', async () => {
		const result = { affected: 1, raw: [] };
		jest.spyOn(TenantAwareCrudService.prototype, 'delete').mockResolvedValue(result);

		await expect(serviceWith(undefined).delete(PARIS)).resolves.toBe(result);
		expect(find).not.toHaveBeenCalled();
	});

	it.each([['not-a-uuid'], ['-6b1e0f2a-0000-4000-8000-00000000a001'], ['{6b1e0f2a-0000-4000-8000-00000000a001']])(
		'leaves a delete by %s, which PostgreSQL reads as no id, to the delete itself',
		async (id) => {
			const result = { affected: 0, raw: [] };
			const base = jest.spyOn(TenantAwareCrudService.prototype, 'delete').mockResolvedValue(result);

			await expect(serviceWith(guard({ beforeDelete: refusing(CURRENCY_LOCKED) })).delete(id)).resolves.toBe(
				result
			);
			expect(find).not.toHaveBeenCalled();
		}
	);

	it('leaves a delete by a malformed id, which names no organization, to the delete itself', async () => {
		const result = { affected: 0, raw: [] };
		const base = jest.spyOn(TenantAwareCrudService.prototype, 'delete').mockResolvedValue(result);
		const accounting = guard({ beforeDelete: refusing(CURRENCY_LOCKED) });

		await expect(serviceWith(accounting).delete('not-a-uuid')).resolves.toBe(result);
		expect(find).not.toHaveBeenCalled();
		expect(accounting.beforeDelete).not.toHaveBeenCalled();
		expect(base).toHaveBeenCalledWith('not-a-uuid', undefined);
	});

	it.each([
		['without hyphens', '6b1e0f2a0000400080000000000a001'.padEnd(32, '0')],
		['in capitals', '6B1E0F2A-0000-4000-8000-00000000A001'],
		['in braces', '{6b1e0f2a-0000-4000-8000-00000000a001}']
	])('asks the guards about an id written %s, which PostgreSQL reads as the same organization', async (_form, id) => {
		const base = jest.spyOn(TenantAwareCrudService.prototype, 'delete');
		const accounting = guard({ beforeDelete: refusing(CURRENCY_LOCKED) });

		await refusalOf(serviceWith(accounting).delete(id));

		expect(find).toHaveBeenCalledWith({ where: { id }, withDeleted: true });
		expect(base).not.toHaveBeenCalled();
	});

	it('asks the guards about an organization that was soft deleted before it is deleted for good', async () => {
		const hidden = { ...stored, deletedAt: new Date('2026-11-20T08:00:00.000Z') };
		find.mockImplementation(async ({ withDeleted }: { withDeleted: boolean }) => (withDeleted ? [hidden] : []));
		const base = jest.spyOn(TenantAwareCrudService.prototype, 'delete');
		const accounting = guard({ beforeDelete: refusing(CURRENCY_LOCKED) });

		await refusalOf(serviceWith(accounting).delete(PARIS));

		expect(accounting.beforeDelete).toHaveBeenCalledWith(hidden, OrganizationDeletionKind.PERMANENT);
		expect(base).not.toHaveBeenCalled();
	});

	it('deletes nothing when the organization cannot be read for the guards', async () => {
		const base = jest.spyOn(TenantAwareCrudService.prototype, 'delete');
		find.mockRejectedValue(new Error('Connection terminated unexpectedly'));
		const accounting = guard({ beforeDelete: refusing(CURRENCY_LOCKED) });

		await expect(serviceWith(accounting).delete(PARIS)).rejects.toThrow('Connection terminated unexpectedly');
		expect(base).not.toHaveBeenCalled();
	});
});

describe('OrganizationUpdateHandler — updates under the guards', () => {
	const fixture = createTenantFixture();
	const stored = {
		id: PARIS,
		name: 'Acme Paris',
		tenantId: fixture.tenantId,
		currency: 'EUR',
		contactId: 'contact-paris'
	};
	const contact = { id: 'contact-paris', country: 'FR' };

	let restore: () => void;
	let organizationService: { findOneByIdString: jest.Mock; create: jest.Mock; update: jest.Mock };
	let self: Record<string, unknown>;

	const handlerWith = (bound: unknown) => {
		self = {
			organizationService,
			activityLogService: { create: jest.fn().mockResolvedValue({}) },
			contactService: {
				findOneOrFailByIdString: jest.fn().mockResolvedValue({ success: true, record: contact })
			},
			moduleRef: { get: jest.fn() },
			trackingSettingsRecorder: { record: jest.fn() },
			logger: { error: jest.fn() },
			changeGuards: bound
		};
		const prototype = OrganizationUpdateHandler.prototype as unknown as { update: (...args: unknown[]) => unknown };
		self.update = prototype.update.bind(self);
	};

	const update = (input: Partial<IOrganizationUpdateInput>) =>
		OrganizationUpdateHandler.prototype.execute.call(
			self,
			new OrganizationUpdateCommand(PARIS, input as IOrganizationUpdateInput)
		);

	beforeEach(() => {
		({ restore } = asTenantUser(fixture));
		organizationService = {
			findOneByIdString: jest.fn().mockResolvedValue(stored),
			create: jest.fn(async (entity) => entity),
			update: jest.fn()
		};
	});

	afterEach(() => {
		restore();
		jest.restoreAllMocks();
	});

	it('refuses an update a guard refuses, with 422, and writes nothing', async () => {
		const accounting = guard({ beforeUpdate: refusing(CURRENCY_LOCKED) });
		handlerWith(accounting);

		const response = await refusalOf(update({ currency: CurrenciesEnum.USD, isDefault: true }));

		expect(response).toMatchObject({ code: ORGANIZATION_CHANGE_REFUSED, refusals: [CURRENCY_LOCKED] });
		expect(accounting.beforeUpdate).toHaveBeenCalledWith(
			{ ...stored, contact },
			expect.objectContaining({ currency: CurrenciesEnum.USD, isDefault: true })
		);
		expect(organizationService.update).not.toHaveBeenCalled();
		expect(organizationService.create).not.toHaveBeenCalled();
		expect(accounting.afterUpdate).not.toHaveBeenCalled();
	});

	it('tells the guards what the organization was and is, each with the contact it links', async () => {
		const profile = guard();
		handlerWith([profile]);
		const saved = { ...stored, name: 'Acme Paris Centre' };
		organizationService.findOneByIdString.mockResolvedValueOnce(stored).mockResolvedValue(saved);

		const answered = await update({ name: 'Acme Paris Centre' });

		expect(organizationService.create).toHaveBeenCalledTimes(1);
		expect(profile.afterUpdate).toHaveBeenCalledWith({ ...stored, contact }, { ...saved, contact });
		expect(answered).toBe(saved);
	});
});

describe('ORGANIZATION_CHANGE_GUARDS through the injector', () => {
	const fixture = createTenantFixture();
	const ORGANIZATION_ID = '6b1e0f2a-0000-4000-8000-00000000a001';
	const stored = { id: ORGANIZATION_ID, name: 'Acme Paris', tenantId: fixture.tenantId };

	/** The service as Nest builds it, over stand-in repositories, with the guards bound when given. */
	const serviceFrom = async (bound?: OrganizationChangeGuards): Promise<OrganizationService> => {
		const providers: Provider[] = [
			OrganizationService,
			{ provide: TypeOrmOrganizationRepository, useValue: { manager: {} } },
			{ provide: MikroOrmOrganizationRepository, useValue: {} }
		];
		if (bound) {
			providers.push({ provide: ORGANIZATION_CHANGE_GUARDS, useValue: bound });
		}
		const module = await Test.createTestingModule({ providers }).compile();
		return module.get(OrganizationService);
	};

	/** The update handler as Nest builds it, over a stand-in organization service, with the guards bound when given. */
	const handlerFrom = async (
		organizationService: Record<string, jest.Mock>,
		bound?: OrganizationChangeGuards
	): Promise<OrganizationUpdateHandler> => {
		const providers: Provider[] = [
			OrganizationUpdateHandler,
			{ provide: OrganizationService, useValue: organizationService },
			{ provide: ActivityLogService, useValue: { create: jest.fn() } },
			{ provide: ContactService, useValue: { findOneOrFailByIdString: jest.fn() } },
			{ provide: TrackingSettingsChangeRecorder, useValue: { record: jest.fn() } }
		];
		if (bound) {
			providers.push({ provide: ORGANIZATION_CHANGE_GUARDS, useValue: bound });
		}
		const module = await Test.createTestingModule({ providers }).compile();
		return module.get(OrganizationUpdateHandler);
	};

	const storedOrganizationService = () => ({
		findOneByIdString: jest.fn().mockResolvedValue(stored),
		create: jest.fn(async (entity) => entity),
		update: jest.fn()
	});

	let restore: () => void;

	beforeEach(() => {
		({ restore } = asTenantUser(fixture));
	});

	afterEach(() => {
		restore();
		jest.restoreAllMocks();
	});

	it('builds the service with no guard bound, and deletes for good without reading the organization', async () => {
		const result = { affected: 1, raw: [] };
		jest.spyOn(TenantAwareCrudService.prototype, 'delete').mockResolvedValue(result);
		const service = await serviceFrom();
		const read = jest.spyOn(service, 'find');

		await expect(service.delete(ORGANIZATION_ID)).resolves.toBe(result);
		expect(read).not.toHaveBeenCalled();
	});

	it('hands the bound guards to the service, which asks them before a delete for good', async () => {
		const base = jest.spyOn(TenantAwareCrudService.prototype, 'delete');
		const accounting = guard({ beforeDelete: refusing(CURRENCY_LOCKED) });
		const service = await serviceFrom([accounting]);
		jest.spyOn(service, 'find').mockResolvedValue([stored] as Organization[]);

		await refusalOf(service.delete(ORGANIZATION_ID));

		expect(accounting.beforeDelete).toHaveBeenCalledWith(stored, OrganizationDeletionKind.PERMANENT);
		expect(base).not.toHaveBeenCalled();
	});

	it('builds the update handler with no guard bound, and saves the update as before', async () => {
		const organizationService = storedOrganizationService();
		const handler = await handlerFrom(organizationService);

		await handler.execute(new OrganizationUpdateCommand(ORGANIZATION_ID, { name: 'Acme Paris Centre' } as never));

		expect(organizationService.create).toHaveBeenCalledWith(
			expect.objectContaining({ id: ORGANIZATION_ID, name: 'Acme Paris Centre' })
		);
	});

	it('hands the bound guard to the update handler, which asks it before writing', async () => {
		const organizationService = storedOrganizationService();
		const accounting = guard({ beforeUpdate: refusing(CURRENCY_LOCKED) });
		const handler = await handlerFrom(organizationService, accounting);

		await refusalOf(
			handler.execute(new OrganizationUpdateCommand(ORGANIZATION_ID, { currency: CurrenciesEnum.USD } as never))
		);

		expect(accounting.beforeUpdate).toHaveBeenCalledTimes(1);
		expect(organizationService.create).not.toHaveBeenCalled();
	});
});
