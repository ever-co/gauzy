import '../entities/internal';

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { PermissionsEnum } from '@gauzy/contracts';
import { Column, DataSource, Entity, ManyToOne, OneToMany, PrimaryColumn } from 'typeorm';
import { RequestContext } from '../context';
import { MultiORMEnum } from '../utils';
import { CrudService } from './crud.service';

/**
 * A plugin adds its relations to an entity under `customFields`, an embedded object: `customFields.repository` is one
 * relation of a project. What a caller asks for behind it is held to the same permissions as behind any other.
 */

@Entity('organization')
class Organization {
	@PrimaryColumn()
	id: string;

	@Column()
	name: string;

	@OneToMany(() => Payment, (payment) => payment.organization)
	payments?: Payment[];
}

@Entity('payment')
class Payment {
	@PrimaryColumn()
	id: string;

	@Column()
	amount: number;

	@ManyToOne(() => Organization, (organization) => organization.payments)
	organization?: Organization;
}

@Entity('user')
class User {
	@PrimaryColumn()
	id: string;

	@Column()
	hash: string;
}

@Entity('repository')
class Repository {
	@PrimaryColumn()
	id: string;

	@ManyToOne(() => User)
	createdByUser?: User;

	@ManyToOne(() => Organization)
	organization?: Organization;
}

class ProjectCustomFields {
	@ManyToOne(() => Repository)
	repository?: Repository;
}

@Entity('project')
class Project {
	@PrimaryColumn()
	id: string;

	@Column(() => ProjectCustomFields)
	customFields?: ProjectCustomFields;
}

const PAYMENTS_BEHIND_CUSTOM_FIELD = ['customFields', 'repository', 'organization', 'payments'];

describe('the relations behind a custom field of a plugin', () => {
	let dataSource: DataSource;
	let service: CrudService<any>;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [Organization, Payment, User, Repository, Project],
			synchronize: true
		});
		await dataSource.initialize();
		const organization = await dataSource.getRepository(Organization).save({ id: 'organization', name: 'Own' });
		await dataSource.getRepository(Payment).save({ id: 'payment', amount: 4200, organization });
		const createdByUser = await dataSource.getRepository(User).save({ id: 'user', hash: 'stored-hash' });
		const repository = await dataSource
			.getRepository(Repository)
			.save({ id: 'repository', organization, createdByUser });
		await dataSource.getRepository(Project).save({ id: 'project', customFields: { repository } });

		class ProjectService extends CrudService<any> {}
		service = new ProjectService(dataSource.getRepository(Project) as never, {} as never);
	});

	afterAll(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	afterEach(() => jest.restoreAllMocks());

	function signIn(permissions: PermissionsEnum[], query: Record<string, unknown> = {}): void {
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
		jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({} as never);
		jest.spyOn(RequestContext, 'currentRequest').mockReturnValue({ query, params: {}, body: {} } as never);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) =>
			permissions.includes(permission as PermissionsEnum)
		);
	}

	const asPath = (segments: string[]) => segments.map((_, index) => segments.slice(0, index + 1).join('.')).slice(1);
	const asObject = (segments: string[]) => segments.reduceRight<unknown>((inner, key) => ({ [key]: inner }), true);

	it.each([
		['paths', asPath(PAYMENTS_BEHIND_CUSTOM_FIELD)],
		['objects', asObject(PAYMENTS_BEHIND_CUSTOM_FIELD)]
	])('refuses the payments of an organization reached through one, as %s', async (_form, relations) => {
		signIn([]);

		await expect(service.findAll({ relations } as never)).rejects.toThrow(ForbiddenException);
	});

	it('answers them to a caller who may read payments', async () => {
		signIn([PermissionsEnum.ORG_PAYMENT_VIEW]);

		const { items } = await service.findAll({ relations: asObject(PAYMENTS_BEHIND_CUSTOM_FIELD) } as never);

		expect(items[0].customFields.repository.organization.payments).toMatchObject([{ amount: 4200 }]);
	});

	it('still answers the relation of the plugin itself', async () => {
		signIn([]);

		const { items } = await service.findAll({ relations: ['customFields.repository'] } as never);

		expect(items[0].customFields.repository).toMatchObject({ id: 'repository' });
	});

	it.each([
		['a filter', { where: { customFields: { repository: { createdByUser: { hash: 'stored-hash' } } } } }],
		['a sort', { order: { customFields: { repository: { createdByUser: { hash: 'ASC' } } } } }],
		['a sort by path', { order: { 'customFields.repository.createdByUser.hash': 'ASC' } }]
	])('refuses %s on a column no answer shows, reached through one', async (_use, query) => {
		signIn([], query);

		await expect(service.findAll(query as never)).rejects.toThrow(BadRequestException);
	});

	it('still filters on the relation of the plugin itself', async () => {
		const query = { where: { customFields: { repository: { id: 'repository' } } } };
		signIn([], query);

		const { total } = await service.findAll(query as never);

		expect(total).toBe(1);
	});
});
