import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { useContainer } from 'class-validator';
import * as request from 'supertest';
import { PERMISSIONS_METADATA } from '@gauzy/constants';
import { FeatureFlagGuard, PermissionGuard, TenantPermissionGuard } from '@gauzy/core';
import { CollectionController } from './collection.controller';
import { CollectionService } from './collection.service';

const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const OTHER_ORGANIZATION = '00000000-0000-4000-8000-000000000003';

/**
 * `GET /collections`, sent over HTTP to the real controller with its real validation pipe. The service answers what it
 * is asked for, and only whether the caller reaches an organization is stood in for, because that reads the database.
 */
describe('GET /collections', () => {
	const findAll = jest.fn();
	let app: NestExpressApplication;

	beforeAll(async () => {
		const membership = { validate: (organizationId: string) => organizationId !== OTHER_ORGANIZATION };
		useContainer({
			get: (type: any) => (type.name === 'OrganizationBelongsToUserConstraint' ? membership : new type())
		});
		const guard = { canActivate: () => true };
		const module = await Test.createTestingModule({
			controllers: [CollectionController],
			providers: [{ provide: CollectionService, useValue: { findAll } }]
		})
			.overrideGuard(TenantPermissionGuard)
			.useValue(guard)
			.overrideGuard(PermissionGuard)
			.useValue(guard)
			.overrideGuard(FeatureFlagGuard)
			.useValue(guard)
			.compile();
		app = module.createNestApplication<NestExpressApplication>();
		// As the API sets it when it starts.
		app.set('query parser', 'extended');
		await app.init();
	});

	afterAll(() => app?.close());

	beforeEach(() => findAll.mockReset().mockResolvedValue({ items: [], total: 0 }));

	it('hands the organization it is asked for to the service', async () => {
		await request(app.getHttpServer())
			.get('/collections')
			.query({ where: { organizationId: ORGANIZATION }, take: 20 })
			.expect(200);
		expect(findAll).toHaveBeenCalledTimes(1);
		const [filter] = findAll.mock.calls[0];
		expect(filter.where.organizationId).toBe(ORGANIZATION);
		expect(filter.take).toBe(20);
	});

	it('still answers a request without a filter', async () => {
		await request(app.getHttpServer()).get('/collections').expect(200, { items: [], total: 0 });
		expect(findAll).toHaveBeenCalledTimes(1);
		expect(findAll.mock.calls[0][0]?.where).toBeUndefined();
	});

	it('refuses an organization the caller does not reach', async () => {
		await request(app.getHttpServer())
			.get('/collections')
			.query({ where: { organizationId: OTHER_ORGANIZATION } })
			.expect(400);
		expect(findAll).not.toHaveBeenCalled();
	});

	it('is documented as the page it answers, not as a list', () => {
		const { paths, components } = SwaggerModule.createDocument(app, new DocumentBuilder().build());
		const answer = paths['/collections'].get?.responses['200'] as { content: Record<string, { schema: object }> };
		expect(answer.content['application/json'].schema).toEqual({
			type: 'object',
			properties: {
				items: { type: 'array', items: { $ref: '#/components/schemas/Collection' } },
				total: { type: 'number' }
			}
		});
		expect(components?.schemas).toHaveProperty('Collection');
	});

	it('is read with the permission to see collections', () => {
		expect(Reflect.getMetadata(PERMISSIONS_METADATA, CollectionController.prototype.findAll)).toEqual([
			'COLLECTIONS_VIEW'
		]);
	});
});
