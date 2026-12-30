import { Column, DataSource, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { IRepositoryModel, RepositoriesService } from './repositories.service';

@Entity('order_test_product')
class ProductFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column({ unique: true })
	code: string;
}

/** An option group cannot be written without its product, and names a sibling and a language only where it has one. */
@Entity('order_test_option_group')
@Index(['name', 'productId'], { unique: true })
@Index(['name'], { unique: true, where: '"productId" IS NULL' })
class OptionGroupFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column({ nullable: true })
	tenantId: string;

	@Column()
	name: string;

	@ManyToOne(() => ProductFixture, { nullable: false })
	@JoinColumn()
	product: ProductFixture;

	@Column()
	productId: string;

	@ManyToOne(() => ProductFixture, { nullable: true })
	@JoinColumn({ referencedColumnName: 'code' })
	replaces: ProductFixture;

	@Column({ nullable: true })
	replacesCode: string;
}

@Entity('order_test_note')
@Index(['productId'], { unique: true })
class NoteFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@ManyToOne(() => ProductFixture, { nullable: true })
	@JoinColumn()
	product: ProductFixture;

	@Column({ nullable: true })
	productId: string;
}

describe('RepositoriesService: what an import needs to know of a table', () => {
	let dataSource: DataSource;
	let service: {
		getRepositoryRelationsGraph(repository: unknown): Promise<IRepositoryModel>;
		requiredTablesFirst(items: IRepositoryModel[]): IRepositoryModel[];
	};

	const graphOf = (entity: new () => object) => service.getRepositoryRelationsGraph(dataSource.getRepository(entity));

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [ProductFixture, OptionGroupFixture, NoteFixture]
		});
		await dataSource.initialize();
		const bare = Object.assign(Object.create(RepositoriesService.prototype), {
			_connectionEntityManager: dataSource.manager,
			baseEntityRelationFields: []
		});
		service = bare as unknown as typeof service;
	});

	afterAll(async () => await dataSource.destroy());

	it('puts a table after the one its rows need, and leaves the others where they are', async () => {
		const items = [await graphOf(NoteFixture), await graphOf(OptionGroupFixture), await graphOf(ProductFixture)];

		const tables = service.requiredTablesFirst(items).map(({ repository }) => repository.metadata.tableName);

		expect(tables).toEqual(['order_test_note', 'order_test_product', 'order_test_option_group']);
	});

	it('maps a link that holds the id of a row, and leaves one that holds a code', async () => {
		const { foreignKeys } = await graphOf(OptionGroupFixture);

		expect(foreignKeys?.map(({ column, isRequired }) => ({ column, isRequired }))).toEqual([
			{ column: 'productId', isRequired: true }
		]);
	});

	it('finds an existing row by a unique index, unless the index covers a part of the rows only', async () => {
		const { uniqueConstraints } = await graphOf(OptionGroupFixture);

		expect(uniqueConstraints).toEqual([['name', 'productId']]);
	});

	it("does not look for a row by the index of a table without a tenant, where it could be anybody's", async () => {
		const { uniqueConstraints } = await graphOf(NoteFixture);

		expect(uniqueConstraints).toEqual([]);
	});
});
