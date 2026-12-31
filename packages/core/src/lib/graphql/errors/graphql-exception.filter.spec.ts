import '../../core/entities/internal';

import { BadRequestException } from '@nestjs/common';
import { CurrentPasswordErrorCode } from '@gauzy/contracts';
import { toSafeHttpException } from '../../core/interceptors/safe-http-exception';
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

	it('still names it once the interceptor of every request has made its body safe', () => {
		const exception = toSafeHttpException(new CurrentPasswordException(CurrentPasswordErrorCode.EMAIL_CODE_REQUIRED));

		const { extensions } = filter.catch(exception);

		expect(extensions).toMatchObject({
			code: CurrentPasswordErrorCode.EMAIL_CODE_REQUIRED,
			details: { acceptsEmailCode: true }
		});
	});

	it('keeps the code of its status for any other refusal, and none of the fields of its body', () => {
		const exception = new BadRequestException({ message: 'Refused', code: 'ECONNREFUSED', config: { token: 'x' } });

		const { extensions } = filter.catch(exception);

		expect(extensions).toMatchObject({ code: 'VALIDATION_FAILED', status: 400 });
		expect(extensions).not.toHaveProperty('details');
	});
});
