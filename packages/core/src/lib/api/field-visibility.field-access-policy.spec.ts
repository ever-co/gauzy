import { CallHandler, ExecutionContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
	FieldAccessMode,
	IFieldAccessDecision,
	IFieldAccessPolicy,
	IViewer,
	PermissionsEnum,
	UserTypeEnum
} from '@gauzy/contracts';
import { firstValueFrom, isObservable, of } from 'rxjs';
import { RequestContext } from '../core/context/request-context';
import { BulkItemRequest } from './bulk';
import { BulkExecutor } from './bulk-executor.service';
import {
	bindFieldAccessPolicy,
	boundFieldAccessPolicy,
	FIELD_ACCESS_POLICY,
	recordTypeOfResource,
	releaseFieldAccessPolicy
} from './field-access-policy';
import { FIELD_MASK, maskFieldValue } from './field-mask';
import { FieldVisibility } from './field-visibility.service';
import { ApiResource } from './query-schema';
import { ResourceProjectionInterceptor } from './resource-projection.interceptor';
import { VisibleWith } from './visible-with.decorator';

/** Fixture resources: the slot does not depend on which domain declares them. */
class Payslip {
	id = 'payslip-1';
	name = 'June';
	salary?: number;
	account?: string;
	owner?: Person;
	lines?: PayslipLine[];

	@VisibleWith(PermissionsEnum.INVOICES_VIEW)
	cost?: number;

	/** Computed: it is on the class, not on the row. */
	get label(): string {
		return `${this.name} (${this.id})`;
	}
}

class PayslipLine {
	id = 'line-1';
	amount = 10;
	note = 'Base';
}

class Person {
	id = 'person-1';
	email = 'jane@example.com';
	payslip?: Payslip;
}

const HIDDEN: IFieldAccessDecision = { mode: FieldAccessMode.HIDDEN };
const READ_ONLY: IFieldAccessDecision = { mode: FieldAccessMode.READ_ONLY };
const EDITABLE: IFieldAccessDecision = { mode: FieldAccessMode.EDITABLE };
const masked = (maskKeep: string | null = null): IFieldAccessDecision => ({ mode: FieldAccessMode.MASKED, maskKeep });

type Rules = Record<string, Record<string, IFieldAccessDecision>>;

/** A policy with fixed rules, by record type and field. It answers only about the fields it is asked about. */
const policyOf = (rules: Rules) => ({
	decide: jest.fn(async (recordType: string, fieldPaths: string[], _viewer: IViewer, _record?: object) => {
		const ofType = rules[recordType] ?? {};
		return Object.fromEntries(fieldPaths.filter((path) => ofType[path]).map((path) => [path, ofType[path]]));
	})
});

let bound: IFieldAccessPolicy | undefined;

/** Binds a policy for one test. */
const bind = <T extends IFieldAccessPolicy>(policy: T): T => {
	bindFieldAccessPolicy(policy);
	bound = policy;
	return policy;
};

/** Signs a caller in, or nobody. */
const signIn = (permissions: PermissionsEnum[] = [], user: Record<string, unknown> | null = {}): void => {
	jest.spyOn(RequestContext, 'currentUser').mockReturnValue(
		user && ({ id: 'user-1', tenantId: 'tenant-1', roleId: 'role-1', permissions, ...user } as any)
	);
	jest.spyOn(RequestContext, 'currentPermissions').mockReturnValue(permissions as any);
	jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue('organization-1' as any);
	jest.spyOn(RequestContext, 'currentToken').mockReturnValue(null as any);
	jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) =>
		permissions.includes(permission as PermissionsEnum)
	);
};

const payslip = (values: Partial<Payslip> = {}): Payslip =>
	Object.assign(new Payslip(), { salary: 4200, account: 'DE4412', cost: 12 }, values);

@ApiResource({ resource: 'payslip', filterable: ['id'] } as any)
class PayslipController {}

class UndeclaredController {}

const httpContext = (request: unknown, controller: unknown = PayslipController): ExecutionContext =>
	({
		getType: () => 'http',
		getClass: () => controller,
		switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({}) })
	}) as unknown as ExecutionContext;

/** Runs a route behind the interceptor as a decorator mounts it: with no provider for `FieldVisibility`. */
const route = (request: unknown, answer: unknown, controller?: unknown) => {
	const handle = jest.fn(() => of(answer));
	const response = new ResourceProjectionInterceptor().intercept(httpContext(request, controller), {
		handle
	} as CallHandler);
	return { handle, response, served: () => firstValueFrom(response) as Promise<any> };
};

beforeEach(() => signIn([PermissionsEnum.INVOICES_VIEW]));

afterEach(() => {
	if (bound) {
		releaseFieldAccessPolicy(bound);
		bound = undefined;
	}
	jest.restoreAllMocks();
});

describe('a field access policy: nothing bound', () => {
	it('projects a response at once and in place, as before the slot existed', () => {
		signIn();
		const row = payslip();
		const page = { items: [row], total: 1 };

		const projected = new FieldVisibility().projectResponse(page);

		expect(projected).toBe(page);
		expect((projected as typeof page).items[0]).toBe(row);
		expect(row).not.toHaveProperty('cost');
		expect(row).toMatchObject({ salary: 4200, account: 'DE4412' });
	});

	it('projects one row at once', () => {
		const row = payslip();

		expect(new FieldVisibility().project(row)).toBe(row);
		expect(row.cost).toBe(12);
	});

	it('refuses no write', async () => {
		await expect(new FieldVisibility().refusedWrites([{ salary: 1 }], 'Payslip')).resolves.toEqual(new Map());
	});

	it('serves a route without asking its controller what it is', async () => {
		const context = httpContext({ body: { salary: 1 } });
		context.getClass = jest.fn();
		const row = payslip();

		const response = new ResourceProjectionInterceptor().intercept(context, { handle: () => of(row) });

		await expect(firstValueFrom(response)).resolves.toBe(row);
		expect(context.getClass).not.toHaveBeenCalled();
	});
});

describe('a field access policy: reads', () => {
	it('hides, masks and serves the fields of a REST response', async () => {
		bind(policyOf({ Payslip: { salary: HIDDEN, account: masked('last4'), name: READ_ONLY, id: EDITABLE } }));

		const served = await route({}, { items: [payslip()], total: 1 }).served();

		expect(JSON.parse(JSON.stringify(served))).toEqual({
			items: [{ id: 'payslip-1', name: 'June', account: '****4412', cost: 12 }],
			total: 1
		});
	});

	it('changes a copy: the row a service still holds keeps its values', async () => {
		bind(policyOf({ Payslip: { salary: HIDDEN, account: masked() } }));
		const row = payslip();
		const untouched = payslip({ id: 'payslip-2' });
		const rows = [row, untouched];

		const [served] = await route({}, rows).served();

		expect(served).not.toBe(row);
		expect(served).toBeInstanceOf(Payslip);
		expect(row).toMatchObject({ salary: 4200, account: 'DE4412' });
		expect(rows).toEqual([row, untouched]);
	});

	it('serves the response itself when the policy withholds nothing', async () => {
		bind(policyOf({ Payslip: { salary: READ_ONLY } }));
		const page = { items: [payslip()], total: 1 };

		await expect(route({}, page).served()).resolves.toBe(page);
	});

	it('is asked after the permissions, about the fields they leave', async () => {
		signIn();
		const policy = bind(policyOf({}));

		const served = await route({}, payslip()).served();

		// `cost` needs a permission the caller lacks, so there is nothing left to decide about it.
		expect(policy.decide.mock.calls[0][1]).toEqual(['id', 'name', 'salary', 'account', 'label']);
		expect(served).not.toHaveProperty('cost');
	});

	it('cannot give back what a permission withholds', async () => {
		signIn();
		bind({ decide: async () => ({ cost: EDITABLE }) });

		expect(await route({}, payslip()).served()).not.toHaveProperty('cost');
	});

	it('is given the viewer, and the record as it was loaded', async () => {
		signIn([PermissionsEnum.ORG_TEAM_VIEW], {
			employeeId: 'employee-1',
			authorizationFlags: { userType: UserTypeEnum.PORTAL }
		});
		let seen: unknown;
		const policy = bind(policyOf({}));
		policy.decide.mockImplementation(async (_type, _fields, _viewer, record) => {
			seen = { ...record };
			return {};
		});

		await route({}, payslip()).served();

		expect(policy.decide.mock.calls[0][2]).toEqual({
			tenantId: 'tenant-1',
			userId: 'user-1',
			organizationId: 'organization-1',
			organizationIds: ['organization-1'],
			roleId: 'role-1',
			permissions: [PermissionsEnum.ORG_TEAM_VIEW],
			userType: UserTypeEnum.PORTAL,
			employeeId: 'employee-1'
		});
		expect(seen).toMatchObject({ cost: 12 });
	});

	it('is not asked when nobody is signed in', async () => {
		signIn([], null);
		const policy = bind(policyOf({ Payslip: { salary: HIDDEN } }));

		expect(await route({}, payslip()).served()).toMatchObject({ salary: 4200 });
		expect(policy.decide).not.toHaveBeenCalled();
	});

	it('reaches the relations that were loaded, each under its own class', async () => {
		bind(policyOf({ PayslipLine: { amount: masked() }, Person: { email: HIDDEN } }));
		const row = payslip({ owner: new Person(), lines: [new PayslipLine(), new PayslipLine()] });

		const served = await route({}, [row]).served();

		expect(served[0].owner).not.toHaveProperty('email');
		expect(served[0].lines.map((line: PayslipLine) => line.amount)).toEqual([FIELD_MASK, FIELD_MASK]);
		expect(served[0]).toMatchObject({ salary: 4200 });
		expect(row.owner.email).toBe('jane@example.com');
	});

	it('terminates on records that hold one another, and withholds in both', async () => {
		bind(policyOf({ Payslip: { salary: HIDDEN }, Person: { email: HIDDEN } }));
		const row = payslip({ owner: new Person() });
		row.owner.payslip = row;

		const served = await route({}, row).served();

		expect(served).not.toHaveProperty('salary');
		expect(served.owner).not.toHaveProperty('email');
		expect(served.owner.payslip).toBe(served);
	});

	it('withholds from a record reached twice in both places', async () => {
		bind(policyOf({ Person: { email: HIDDEN } }));
		const owner = new Person();

		const served = await route({}, [payslip({ owner }), payslip({ owner })]).served();

		expect(served[0].owner).not.toHaveProperty('email');
		expect(served[1].owner).not.toHaveProperty('email');
	});

	it('takes the record type of a plain row from the resource its controller declares', async () => {
		bind(policyOf({ Payslip: { salary: HIDDEN } }));
		const page = { items: [{ id: 'payslip-1', salary: 4200 }], total: 1 };

		expect(await route({}, page).served()).toEqual({ items: [{ id: 'payslip-1' }], total: 1 });
		expect(await route({}, page, UndeclaredController).served()).toEqual(page);
	});

	it('tells a page from a record that has items of its own', async () => {
		bind(policyOf({ Payslip: { total: HIDDEN } }));
		const line = { id: 'line-1', total: 1 };

		expect(await route({}, { items: [line], total: 1 }).served()).toEqual({ items: [{ id: 'line-1' }], total: 1 });
		expect(await route({}, { id: 'payslip-1', items: [line], total: 1 }).served()).toEqual({
			id: 'payslip-1',
			items: [line]
		});
	});

	it('withholds from a record that is frozen, as a cache may keep it', async () => {
		bind(policyOf({ Payslip: { salary: masked(), account: HIDDEN } }));

		const served = await new FieldVisibility().projectResponse(Object.freeze(payslip()));

		expect(served).toMatchObject({ salary: FIELD_MASK, cost: 12 });
		expect(served).not.toHaveProperty('account');
	});

	it('hides and masks a computed field', async () => {
		bind(policyOf({ Payslip: { label: masked('first4') } }));
		expect((await route({}, payslip()).served()).label).toBe('June****');

		releaseFieldAccessPolicy(bound);
		bind(policyOf({ Payslip: { label: HIDDEN } }));
		expect((await route({}, payslip()).served()).label).toBeUndefined();
	});

	it('withholds a field whose mode it does not know', async () => {
		bind({ decide: async () => ({ salary: { mode: 'SOMETHING_NEW' } as unknown as IFieldAccessDecision }) });

		expect(await route({}, payslip()).served()).not.toHaveProperty('salary');
	});

	it('fails the request when the policy fails, rather than serving the record', async () => {
		bind({ decide: async () => Promise.reject(new Error('The rules could not be read.')) });

		await expect(route({}, payslip()).served()).rejects.toThrow('The rules could not be read.');
	});

	it('projects one row for a caller that projects by hand', async () => {
		signIn();
		bind(policyOf({ Payslip: { salary: masked() } }));
		const row = payslip();

		const projected = await new FieldVisibility().project(row);

		expect(projected).toMatchObject({ salary: FIELD_MASK });
		expect(projected).not.toHaveProperty('cost');
		expect(row.salary).toBe(4200);
	});

	it('takes the record type from the class a row is projected as', async () => {
		bind(policyOf({ Payslip: { salary: HIDDEN } }));

		await expect(new FieldVisibility().project({ id: '1', salary: 1 } as object, Payslip)).resolves.toEqual({
			id: '1'
		});
	});
});

describe('a field access policy: `fields=`', () => {
	const asking = (...fields: string[]) => ({ apiQuery: { fields } });

	it('refuses a selection that names a hidden field', async () => {
		bind(policyOf({ Payslip: { salary: HIDDEN } }));

		await expect(route(asking('id', 'salary'), { items: [payslip()] }).served()).rejects.toMatchObject({
			status: 403,
			code: 'PERMISSION_DENIED',
			message: "Field 'Payslip.salary' is not readable by this caller.",
			details: { field: 'salary', resource: 'payslip' }
		});
	});

	it('serves the mask of a masked field, and a response that hides a field nobody asked for', async () => {
		bind(policyOf({ Payslip: { salary: HIDDEN, account: masked() } }));

		const served = await route(asking('id', 'account'), payslip()).served();

		expect(served.account).toBe(FIELD_MASK);
		expect(served).not.toHaveProperty('salary');
	});

	it('does not refuse a field of the same name that only a relation hides', async () => {
		bind(policyOf({ Person: { id: HIDDEN } }));

		await expect(route(asking('id'), payslip({ owner: new Person() })).served()).resolves.toMatchObject({
			id: 'payslip-1'
		});
	});
});

describe('a field access policy: a GraphQL field', () => {
	const guard = <T>(value: T, options: Record<string, unknown> = {}) => {
		const read = jest.fn(() => value);
		const answer = new FieldVisibility().guard(PermissionsEnum.INVOICES_VIEW, read, {
			resource: 'Payslip',
			field: 'salary',
			...options
		});
		return { read, answer };
	};

	it('denies a hidden field without reading it', async () => {
		bind(policyOf({ Payslip: { salary: HIDDEN } }));
		const { read, answer } = guard(4200);

		await expect(answer).rejects.toMatchObject({
			code: 'PERMISSION_DENIED',
			details: { field: 'salary', resource: 'payslip' }
		});
		expect(read).not.toHaveBeenCalled();
	});

	it('hands the denial to a surface that collects them', async () => {
		bind(policyOf({ Payslip: { salary: HIDDEN } }));
		const onDenied = jest.fn();

		await expect(guard(4200, { onDenied }).answer).resolves.toBeNull();
		expect(onDenied).toHaveBeenCalledWith(expect.objectContaining({ code: 'PERMISSION_DENIED' }));
	});

	it('serves a readable field, and passes the record on to the policy', async () => {
		const policy = bind(policyOf({ Payslip: { salary: READ_ONLY } }));
		const record = payslip();

		await expect(guard(4200, { record }).answer).resolves.toBe(4200);
		expect(policy.decide).toHaveBeenCalledWith('Payslip', ['salary'], expect.anything(), record);
	});

	it('serves the mask of a text, and denies a field whose type cannot carry one', async () => {
		bind(policyOf({ Payslip: { salary: masked('last2') } }));

		await expect(guard('DE4412').answer).resolves.toBe('****12');
		await expect(guard(null).answer).resolves.toBeNull();
		await expect(guard(4200).answer).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
	});

	it('is not asked about a field the permission withholds, or one that is not named', async () => {
		const policy = bind(policyOf({ Payslip: { salary: HIDDEN } }));

		await expect(guard(4200, { field: undefined }).answer).resolves.toBe(4200);
		signIn();
		await expect(guard(4200).answer).rejects.toMatchObject({
			details: { requiredPermission: PermissionsEnum.INVOICES_VIEW }
		});
		expect(policy.decide).not.toHaveBeenCalled();
	});
});

describe('a field access policy: a single write', () => {
	it.each([
		['a read-only', READ_ONLY],
		['a masked', masked()],
		['a hidden', HIDDEN]
	])('refuses a body that carries %s field, before the handler runs', async (_mode, decision) => {
		const policy = bind(policyOf({ Payslip: { salary: decision, name: EDITABLE } }));
		const { handle, served } = route({ body: { name: 'July', salary: null } }, payslip());

		await expect(served()).rejects.toMatchObject({
			status: 403,
			code: 'PERMISSION_DENIED',
			message: "Field 'Payslip.salary' is not writable by this caller.",
			details: { field: 'salary', resource: 'payslip' }
		});
		expect(handle).not.toHaveBeenCalled();
		// A body is what the caller says, not the stored record: a rule is never decided from it.
		expect(policy.decide.mock.calls[0][3]).toBeUndefined();
	});

	it('lets a body through that carries editable fields, or a withheld one as `undefined`', async () => {
		bind(policyOf({ Payslip: { salary: READ_ONLY, name: EDITABLE } }));
		const { handle, served } = route({ body: { name: 'July', note: 'x', salary: undefined } }, payslip());

		await served();

		expect(handle).toHaveBeenCalledTimes(1);
	});

	it('checks each entry of a list', async () => {
		bind(policyOf({ Payslip: { salary: READ_ONLY } }));

		await expect(route({ body: [{ name: 'July' }, { salary: 1 }] }, []).served()).rejects.toMatchObject({
			details: { field: 'salary' }
		});
	});

	it.each([
		['its identifier, where the rule names the relation', 'owner', { ownerId: 'person-1' }, 'ownerId'],
		['the identifiers of a list', 'tags', { tagIds: [] }, 'tagIds'],
		['itself, where the rule names the identifier', 'ownerId', { owner: { id: 'person-1' } }, 'owner'],
		['a list, where the rule names the identifiers', 'tagIds', { tags: [{ id: 'tag-1' }] }, 'tags'],
		['an empty list, which clears it', 'tagIds', { tags: [] }, 'tags'],
		['nothing, which clears it', 'ownerId', { owner: null }, 'owner']
	])('refuses a relation written as %s', async (_what, ruled, body, field) => {
		bind(policyOf({ Payslip: { [ruled]: READ_ONLY } }));

		await expect(route({ body }, payslip()).served()).rejects.toMatchObject({
			message: `Field 'Payslip.${field}' is not writable by this caller.`,
			details: { field }
		});
	});

	it('reads only the answers of the policy: a field may bear the name of something every object has', async () => {
		bind({ decide: async () => ({}) });

		await expect(route({ body: { toString: 'x', valueOf: 'y' } }, 'done').served()).resolves.toBe('done');
	});

	it('still answers with an observable, which is what an interceptor owes the router', () => {
		bind(policyOf({}));

		expect(isObservable(route({}, payslip()).response)).toBe(true);
	});
});

describe('a field access policy: a batch', () => {
	interface Row {
		id?: string;
		name?: string;
		salary?: number;
	}

	const items: BulkItemRequest<Row>[] = [
		{ op: 'update', id: '1', name: 'July' },
		{ op: 'update', id: '2', salary: 1 },
		{ op: 'delete', id: '3', salary: 1 } as BulkItemRequest<Row>,
		{ op: 'create', name: 'August' }
	];

	const run = (request: { atomic?: boolean } = {}) => {
		const applied: (string | undefined)[] = [];
		const result = new BulkExecutor(new FieldVisibility()).execute<Row>(
			{ items, ...request },
			async (item, context) => {
				applied.push(item.id ?? item.name);
				return { index: context.index, id: item.id ?? 'new', resource: 'payslip' };
			},
			{ resource: 'payslip', transaction: async (work) => work(undefined) }
		);
		return { applied, result };
	};

	it('fails the item that carries a refused field, and applies the others', async () => {
		const policy = bind(policyOf({ Payslip: { salary: READ_ONLY } }));

		const { applied, result } = run();

		expect(await result).toMatchObject({
			succeededCount: 3,
			failedCount: 1,
			failed: [{ index: 1, code: 'PERMISSION_DENIED' }]
		});
		expect(applied).toEqual(['1', '3', 'August']);
		// One question for the batch, about what its items write: not `op`, and nothing of a deletion.
		expect(policy.decide.mock.calls.map(([type, fields]) => [type, fields])).toEqual([
			['Payslip', ['id', 'name', 'salary']]
		]);
	});

	it('refuses an atomic batch as a whole', async () => {
		bind(policyOf({ Payslip: { salary: READ_ONLY } }));

		await expect(run({ atomic: true }).result).rejects.toMatchObject({ status: 409 });
	});
});

describe('a field access policy: the binding', () => {
	it('is consulted by every `FieldVisibility` of the process, until the application shuts down', async () => {
		const policy = policyOf({ Payslip: { salary: HIDDEN } });
		const module = await Test.createTestingModule({
			providers: [FieldVisibility, { provide: FIELD_ACCESS_POLICY, useValue: policy }]
		}).compile();
		await module.init();

		expect(boundFieldAccessPolicy()).toBe(policy);
		expect(await new FieldVisibility().projectResponse(payslip())).not.toHaveProperty('salary');

		await module.close();

		expect(boundFieldAccessPolicy()).toBeUndefined();
	});

	it('is optional', async () => {
		const module = await Test.createTestingModule({ providers: [FieldVisibility] }).compile();

		expect(module.get(FieldVisibility)).toBeInstanceOf(FieldVisibility);
		expect(boundFieldAccessPolicy()).toBeUndefined();
	});

	it('takes the same policy twice, and refuses a second one', () => {
		const policy = bind(policyOf({}));

		expect(() => bindFieldAccessPolicy(policy)).not.toThrow();
		expect(() => bindFieldAccessPolicy(policyOf({}))).toThrow('Two field access policies are bound');

		releaseFieldAccessPolicy(policyOf({}));
		expect(boundFieldAccessPolicy()).toBe(policy);
	});
});

describe('recordTypeOfResource', () => {
	it.each([
		['task', 'Task'],
		['time_log', 'TimeLog'],
		['organizationContact', 'OrganizationContact'],
		['PaymentMethodToken', 'PaymentMethodToken']
	])('reads %s as %s', (resource, recordType) => {
		expect(recordTypeOfResource(resource)).toBe(recordType);
	});
});

describe('maskFieldValue', () => {
	it.each([
		['the whole text', 'jane@example.com', null, '****'],
		['all but the last characters', 'DE4412345678', 'last4', '****5678'],
		['all but the first characters', 'DE4412345678', 'first2', 'DE****'],
		['a number', 1234567, 'last3', '****567'],
		['a value no longer than what it would keep', '1234', 'last4', '****'],
		['a value with a part nobody knows', 'DE4412345678', 'middle4', '****'],
		['a value with nothing to keep', 'DE4412345678', 'last0', '****'],
		['a date', new Date(0), 'last4', '****'],
		['an object', { iban: 'DE44' }, 'last4', '****'],
		['an empty text', '', null, '****'],
		['a value that is not there', null, 'last4', null],
		['a value that was not read', undefined, null, undefined]
	])('masks %s', (_what, value, maskKeep, expected) => {
		expect(maskFieldValue(value, maskKeep)).toBe(expected);
	});
});
