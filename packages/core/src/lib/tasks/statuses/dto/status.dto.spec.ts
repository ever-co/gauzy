/**
 * This import must stay FIRST, before any import that pulls a core entity — see `channel.controller.spec.ts`
 * for the cycle it avoids.
 */
import '../../../core/entities/internal';

import { ValidationPipe } from '@nestjs/common';
import { CreateStatusDTO } from './create-status.dto';
import { UpdatesStatusDTO } from './update-status.dto';

/**
 * `isWaiting`, `isClosed` and `customerLabels` are the helpdesk's to set. The status routes run their DTO under
 * `whitelist: true`; the create DTO used to be the whole entity and the update DTO all of it made optional, which
 * accepts every documented column, so both leave the three out.
 */
describe('Task status REST DTOs — a body cannot set the helpdesk columns', () => {
	// As `TaskStatusController.create`, `update` and `markAsDefault` validate a body.
	const pipe = new ValidationPipe({ transform: true, whitelist: true });
	const existing = {
		name: 'In review',
		value: 'in-review',
		description: 'A colleague looks at it',
		order: 3,
		icon: 'task-statuses/in-review.svg',
		color: '#F3D8B0',
		isCollapsed: true,
		isDefault: true,
		isTodo: false,
		isInProgress: true,
		isDone: false
	};
	const body = {
		...existing,
		// Stands in for the organization, whose membership check needs a repository.
		sentTo: 'organization-1',
		isWaiting: true,
		isClosed: true,
		customerLabels: { en: 'With our team' }
	};

	it.each([
		['CreateStatusDTO', CreateStatusDTO],
		['UpdatesStatusDTO', UpdatesStatusDTO]
	])('%s drops them and keeps every member it took before', async (_name, metatype) => {
		const value = await pipe.transform({ ...body }, { type: 'body', metatype, data: '' });

		expect(value).toMatchObject(existing);
		expect(value).not.toHaveProperty('isWaiting');
		expect(value).not.toHaveProperty('isClosed');
		expect(value).not.toHaveProperty('customerLabels');
	});
});
