import { IsObject, IsOptional } from 'class-validator';
import { AbstractValidationPipe } from './abstract-validation.pipe';

class FilterDTO {
	@IsOptional()
	@IsObject()
	where?: Record<string, unknown>;
}

/** The pipe validates a part of the request against the class it names for it, whatever the route declares. */
describe('AbstractValidationPipe', () => {
	const pipe = new AbstractValidationPipe({ whitelist: true }, { query: FilterDTO });

	it('refuses a reserved key of the query it validates against its class, which it would drop', async () => {
		const query = { where: { valueOf: '1' } };

		await expect(pipe.transform(query, { type: 'query', metatype: Object })).rejects.toMatchObject({
			code: 'VALIDATION_RESERVED_KEY',
			details: { key: 'valueOf', path: 'where.valueOf', location: 'query' }
		});
	});

	it('hands on a body it has no class for, reserved key included, as before', async () => {
		const body = { where: { valueOf: '1' } };

		await expect(pipe.transform(body, { type: 'body', metatype: Object })).resolves.toEqual(body);
	});
});
