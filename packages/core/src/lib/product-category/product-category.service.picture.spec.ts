// Loads the entity graph first, as the application does.
import '../core/entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { DataSource, EntitySchema } from 'typeorm';
import { RequestContext } from '../core/context';
import { CrudService } from '../core/crud/crud.service';
import { MultiORMEnum } from '../core/utils';
import { ProductCategory } from './product-category.entity';
import { ProductCategoryService } from './product-category.service';

/**
 * An edit writes the category's columns by a statement of its own, so the picture it names is held to the caller's
 * tenant before the write, as a new category's is.
 *
 * The pictures are read from a real SQLite table, through TypeORM under both ORM settings.
 */
const CATEGORY = { id: 'category-1', tenantId: 'tenant-1', organizationId: 'organization-1' };

const ImageAssetSchema = new EntitySchema<any>({
	name: 'ImageAssetSpecRow',
	tableName: 'image_asset_spec_row',
	columns: { id: { primary: true, type: 'varchar' }, tenantId: { type: 'varchar', nullable: true } }
});

const CategorySchema = new EntitySchema<any>({
	name: 'ProductCategory',
	target: ProductCategory,
	tableName: 'product_category',
	columns: {
		id: { primary: true, type: 'varchar' },
		tenantId: { type: 'varchar' },
		organizationId: { type: 'varchar' },
		slug: { type: 'varchar', nullable: true },
		imageId: { type: 'varchar', nullable: true }
	},
	relations: {
		image: { type: 'many-to-one', target: 'ImageAssetSpecRow', joinColumn: { name: 'imageId' } }
	}
});

describe.each([MultiORMEnum.TypeORM, MultiORMEnum.MikroORM])(
	'ProductCategoryService.updateProductCategory: whose picture an edit may name, under %s',
	(orm) => {
		let dataSource: DataSource;
		let service: ProductCategoryService;

		beforeEach(async () => {
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: ':memory:',
				entities: [ImageAssetSchema, CategorySchema],
				synchronize: true,
				logging: false,
				invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
			});
			await dataSource.initialize();
			await dataSource.getRepository('ImageAssetSpecRow').insert([
				{ id: 'picture-mine', tenantId: 'tenant-1' },
				{ id: 'picture-shared', tenantId: null },
				{ id: 'picture-foreign', tenantId: 'tenant-2' }
			]);
			await dataSource.getRepository(ProductCategory).insert({ ...CATEGORY, slug: 'before' } as any);

			// The one MikroORM statement of the edit, run on the same table
			const entityManager = {
				nativeUpdate: async (entity: any, _where: unknown, { updatedAt: _updatedAt, ...columns }: any) =>
					dataSource.getRepository(entity).update({ id: CATEGORY.id } as any, columns)
			};
			const mikroOrmRepository = {
				getEntityManager: () => ({ transactional: async (work: any) => work(entityManager) })
			};

			service = new ProductCategoryService(
				dataSource.getRepository(ProductCategory) as any,
				mikroOrmRepository as any
			);
			jest.spyOn(CrudService.prototype as any, 'ormType', 'get').mockReturnValue(orm);
			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(CATEGORY.tenantId);
			jest.spyOn(service, 'findOneByIdString').mockResolvedValue({ ...CATEGORY } as any);
			jest.spyOn(service as any, 'reload').mockResolvedValue({ ...CATEGORY });
		});

		afterEach(async () => {
			jest.restoreAllMocks();
			await dataSource?.destroy();
		});

		const edit = (entity: Record<string, unknown>) => service.updateProductCategory(CATEGORY.id, entity as any);
		const stored = async () => {
			const { slug, imageId } = await dataSource
				.getRepository(ProductCategory)
				.findOneByOrFail({ id: CATEGORY.id });
			return { slug, imageId };
		};

		it.each([
			['its id', { imageId: 'picture-foreign' }],
			['an object', { image: { id: 'picture-foreign' } }]
		])('refuses a picture of another tenant named by %s, and writes nothing', async (_form, picture) => {
			await expect(edit({ slug: 'after', ...picture })).rejects.toBeInstanceOf(ForbiddenException);
			expect(await stored()).toEqual({ slug: 'before', imageId: null });
		});

		it('still takes a picture of the tenant, and one that belongs to no tenant', async () => {
			await edit({ imageId: 'picture-mine' });
			expect(await stored()).toEqual({ slug: 'before', imageId: 'picture-mine' });

			await edit({ imageId: 'picture-shared' });
			expect(await stored()).toEqual({ slug: 'before', imageId: 'picture-shared' });
		});

		it('still takes the picture off, and edits a category without naming one', async () => {
			await edit({ imageId: 'picture-mine' });
			await edit({ imageId: null, slug: 'after' });
			expect(await stored()).toEqual({ slug: 'after', imageId: null });
		});
	}
);
