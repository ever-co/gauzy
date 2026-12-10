// Must stay first: see time-log.service.spec.ts.
import '../../../../core/entities/internal';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
	TimeLogBudgetQueryDTO,
	TimeLogDailyReportQueryDTO,
	TimeLogLimitQueryDTO,
	TimeLogListQueryDTO,
	TimeLogQueryDTO
} from '.';

/**
 * The time log reads validate their query with `whitelist: true`, which drops any parameter the DTO does not declare.
 * `includeSlotless` is offered on the entry list only (`GET /timesheet/time-log`): every report, total and budget
 * read drops it, and answers as it did.
 */
describe('includeSlotless on the time log queries', () => {
	/** The query as the route's pipe leaves it: transformed, then stripped of what the DTO does not declare. */
	const parsed = async (metatype: new () => object, query: Record<string, unknown>) => {
		const dto = plainToInstance(metatype, query) as Record<string, unknown>;
		const errors = await validate(dto, { whitelist: true });
		const flagErrors = errors.filter((error) => error.property === 'includeSlotless');
		expect(flagErrors).toEqual([]);
		return dto;
	};

	it('keeps the opt-in as a boolean on the entry list', async () => {
		await expect(parsed(TimeLogListQueryDTO, { includeSlotless: 'true' })).resolves.toMatchObject({
			includeSlotless: true
		});
		await expect(parsed(TimeLogListQueryDTO, { includeSlotless: 'false' })).resolves.toMatchObject({
			includeSlotless: false
		});
	});

	it('leaves the opt-in unset when the query does not send it', async () => {
		const query = await parsed(TimeLogListQueryDTO, {});

		expect(query.includeSlotless).toBeUndefined();
	});

	it.each([TimeLogQueryDTO, TimeLogDailyReportQueryDTO, TimeLogLimitQueryDTO, TimeLogBudgetQueryDTO])(
		'drops the opt-in on the other reads (%p)',
		async (metatype) => {
			const query = await parsed(metatype, { includeSlotless: 'true' });

			expect(query).not.toHaveProperty('includeSlotless');
		}
	);
});
