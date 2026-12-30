import '../core/entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { RequestContext } from '../core/context';
import { CrudService } from '../core/crud/crud.service';
import { relationGraphOf } from '../core/testing/relation-graph';
import { MultiORMEnum } from '../core/utils';
import { Language } from './language.entity';
import { LanguageController } from './language.controller';
import { LanguageService } from './language.service';

/**
 * `GET /languages` answers without a sign-in, and a language is shared by every tenant: its read may say which
 * languages it wants, never what is joined to them.
 */
describe('the public list of languages', () => {
	const english = { id: 'language-1', name: 'English', code: 'en', is_system: true };
	let findAndCount: jest.Mock;
	let controller: LanguageController;

	beforeEach(() => {
		findAndCount = jest.fn().mockResolvedValue([[english], 1]);
		const repository = { metadata: relationGraphOf(Language), findAndCount };
		const service = new LanguageService(repository as never, {} as never);

		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
		jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({} as never);
		controller = new LanguageController(service);
	});

	afterEach(() => jest.restoreAllMocks());

	const readOptions = () => findAndCount.mock.calls[0][0] ?? {};

	it.each([
		['no parameter', {}],
		['the parameter the clients send', { is_system: 'true' }]
	])('answers every language with %s', async (_case: string, query: Record<string, unknown>) => {
		await expect(controller.findAll(query)).resolves.toEqual({ items: [english], total: 1 });

		expect(readOptions().where).toBeUndefined();
	});

	it.each([
		['relations', ['organizationLanguages', 'organizationLanguages.organization']],
		['relations', { organizationLanguages: { tenant: true } }],
		['relations', 'createdByUser'],
		['loadRelationIds', 'true']
	])('answers the languages alone when the query states %s', async (name: string, value: unknown) => {
		await expect(controller.findAll({ [name]: value })).resolves.toEqual({ items: [english], total: 1 });

		expect(readOptions().relations).toBeUndefined();
		expect(readOptions().loadRelationIds).toBeUndefined();
	});

	it.each([
		['a filter', { where: { organizationLanguages: { organization: { name: 'A' } } } }],
		['a sort', { order: { organizationLanguages: { organization: { name: 'ASC' } } } }]
	])('refuses %s on the organizations that use a language', async (_case: string, query: Record<string, unknown>) => {
		await expect(controller.findAll(query)).rejects.toThrow(ForbiddenException);

		expect(findAndCount).not.toHaveBeenCalled();
	});

	it('still filters, sorts and pages on the language itself', async () => {
		await controller.findAll({ where: { code: 'en' }, order: { name: 'ASC' }, take: 5, skip: 0 });

		expect(readOptions()).toMatchObject({ where: { code: 'en' }, order: { name: 'ASC' }, take: 5 });
	});

	it('is backed by a read that refuses the organizations of a language by itself', async () => {
		const service = new LanguageService({ metadata: relationGraphOf(Language), findAndCount } as never, {} as never);

		await expect(service.findAll({ relations: ['organizationLanguages'] } as never)).rejects.toThrow(
			ForbiddenException
		);
	});
});
