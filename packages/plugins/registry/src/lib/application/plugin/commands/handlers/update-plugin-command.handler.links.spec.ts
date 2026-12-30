/**
 * The plugin store opens the homepage and the repository of a plugin as links, and both took any text. A new value must
 * be an http or https address. A stored one that an edit form sends back stays accepted, whatever it is.
 */
jest.mock('@gauzy/core', () => ({ RequestContext: {} }));
jest.mock('../../../../domain', () => ({
	PluginService: class {},
	PluginSourceService: class {},
	PluginVersionService: class {}
}));
jest.mock('../../../../shared', () => ({}));
jest.mock('../../../../shared/dto/plugin-version.dto', () => ({ PluginVersionDTO: class {} }));
jest.mock('../../../../shared/dto/update-plugin-version.dto', () => ({ UpdatePluginVersionDTO: class {} }));
jest.mock('../../../../shared/dto/plugin-subscription-plan.dto', () => ({
	CreatePluginSubscriptionPlanDTO: class {},
	UpdatePluginSubscriptionPlanDTO: class {}
}));
jest.mock('../../../strategies', () => ({ SubscriptionPlanOperationFactory: {} }));

import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreatePluginDTO } from '../../../../shared/dto/create-plugin.dto';
import { UpdatePluginDTO } from '../../../../shared/dto/update-plugin.dto';
import { UpdatePluginCommandHandler } from './update-plugin-command.handler';

const PLUGIN = '11111111-1111-4111-8111-111111111111';
const LINKS = ['homepage', 'repository'] as const;
const REFUSED = ['javascript:void(0)', 'file:///srv/plugin', 'ftp://example.com/plugin', 'example.com', 'my plugin'];
const ACCEPTED = ['https://example.com/plugin', 'http://localhost:4200', 'https://example.com/a/b?c=d#e'];

async function refusedFields(dto: typeof CreatePluginDTO | typeof UpdatePluginDTO, body: object): Promise<string[]> {
	const errors = await validate(plainToInstance(dto as new () => object, body));
	return errors.map((error) => error.property);
}

function handlerFor(stored: object) {
	const queryRunner = {
		connect: jest.fn(),
		startTransaction: jest.fn(),
		commitTransaction: jest.fn(),
		rollbackTransaction: jest.fn(),
		release: jest.fn()
	};
	const plugins = {
		findOneOrFailByIdString: jest.fn(async () => ({ success: true, record: stored })),
		findOneByIdString: jest.fn(async () => stored),
		update: jest.fn(async (_id: string, _changes: object) => undefined)
	};
	const handler = new UpdatePluginCommandHandler(
		{} as never,
		{} as never,
		plugins as never,
		{ createQueryRunner: () => queryRunner } as never,
		{} as never
	);
	return { handler, plugins };
}

describe.each(LINKS)('the %s of a plugin', (link) => {
	it.each(REFUSED)('is refused on create when it is %s', async (value) => {
		expect(await refusedFields(CreatePluginDTO, { [link]: value })).toContain(link);
	});

	it.each([...ACCEPTED, '', null, undefined])('is accepted on create when it is %s', async (value) => {
		expect(await refusedFields(CreatePluginDTO, { [link]: value })).not.toContain(link);
	});

	it.each(REFUSED)('is refused on update when it becomes %s', async (value) => {
		const { handler, plugins } = handlerFor({ id: PLUGIN, [link]: 'https://example.com' });

		await expect(handler.execute({ id: PLUGIN, input: { [link]: value } } as never)).rejects.toThrow(
			BadRequestException
		);
		expect(plugins.update).not.toHaveBeenCalled();
	});

	it.each([...ACCEPTED, '', null, undefined])('is accepted on update when it becomes %s', async (value) => {
		const { handler, plugins } = handlerFor({ id: PLUGIN, [link]: 'https://example.com' });

		await handler.execute({ id: PLUGIN, input: { [link]: value } } as never);

		expect(plugins.update).toHaveBeenCalledWith(PLUGIN, expect.objectContaining({ [link]: value }));
	});

	it('may be sent back as it is stored, even when it is no web address', async () => {
		const { handler, plugins } = handlerFor({ id: PLUGIN, [link]: 'example.com' });

		await handler.execute({ id: PLUGIN, input: { [link]: 'example.com', name: 'Renamed' } } as never);

		expect(await refusedFields(UpdatePluginDTO, { id: PLUGIN, [link]: 'example.com' })).not.toContain(link);
		expect(plugins.update).toHaveBeenCalledWith(PLUGIN, expect.objectContaining({ name: 'Renamed' }));
	});
});
