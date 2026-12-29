import '../../core/entities/internal';

import { BadRequestException } from '@nestjs/common';
import { CurrentPasswordErrorCode } from '@gauzy/contracts';
import { CurrentPasswordException } from '../../user/current-password';
import { GraphqlExceptionFilter } from './graphql-exception.filter';

describe('GraphqlExceptionFilter', () => {
	const filter = new GraphqlExceptionFilter();

	it.each(Object.values(CurrentPasswordErrorCode))('names %s as the REST answer does', (code) => {
		const exception = new CurrentPasswordException(code);

		const { message, extensions } = filter.catch(exception);

		expect(message).toBe(exception.message);
		expect(extensions).toMatchObject({ code, status: 400, details: { acceptsEmailCode: true } });
	});

	it('keeps the code of its status for any other refusal, and none of the fields of its body', () => {
		const exception = new BadRequestException({ message: 'Refused', code: 'ECONNREFUSED', config: { token: 'x' } });

		const { extensions } = filter.catch(exception);

		expect(extensions).toMatchObject({ code: 'VALIDATION_FAILED', status: 400 });
		expect(extensions).not.toHaveProperty('details');
	});
});
