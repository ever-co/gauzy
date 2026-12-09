jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore());

import { HttpStatus } from '@nestjs/common';
import { ApiErrorCode, ApiException } from '@gauzy/core';
import { InMemoryTypeOrmRepository, UniqueViolation } from '../testing/in-memory-typeorm.repository';
import { AdminJobControl } from './admin-job-control.entity';
import { AdminJobControlService, IAdminJobControlChange } from './admin-job-control.service';

const JOB = 'invoice-reminders';
const MARIE = '6f1c2a40-0000-4000-8000-000000000001';
const PAUL = '6f1c2a40-0000-4000-8000-000000000002';

function controlsOver(...rows: Partial<AdminJobControl>[]) {
	const repository = new InMemoryTypeOrmRepository<AdminJobControl>([['jobId']]);
	repository.seed(...rows);
	const service = new AdminJobControlService(repository as never, {} as never);
	return { service, repository };
}

function pause(version: number, reason = 'Mail server maintenance'): IAdminJobControlChange {
	return { paused: true, reason, version };
}

/** The status, code and details a change was refused with. */
async function refusalOf(attempt: Promise<unknown>) {
	try {
		await attempt;
	} catch (error) {
		const refusal = error as ApiException;
		return { status: refusal.getStatus(), code: refusal.code, details: refusal.details };
	}
	throw new Error('The change was accepted.');
}

describe('AdminJobControlService', () => {
	it('reads a job nobody controlled as running as declared, at version 0', async () => {
		const { service } = controlsOver();

		expect(await service.findControl(JOB)).toEqual({
			jobId: JOB,
			paused: false,
			scheduleOverride: null,
			reason: null,
			changedById: null,
			version: 0
		});
	});

	it('writes the first control at version 1, as an installation row', async () => {
		const { service, repository } = controlsOver();

		const control = await service.change(JOB, pause(0), MARIE);

		expect(control).toEqual(
			expect.objectContaining({ paused: true, reason: 'Mail server maintenance', changedById: MARIE, version: 1 })
		);
		expect(repository.rows[0]).toEqual(expect.objectContaining({ tenantId: null, organizationId: null }));
	});

	it('raises the version by one and changes only what the change states', async () => {
		const { service } = controlsOver();
		await service.change(JOB, { scheduleOverride: 'every:300000', reason: 'Less often', version: 0 }, MARIE);

		const control = await service.change(JOB, pause(1), PAUL);

		expect(control).toEqual(
			expect.objectContaining({ paused: true, scheduleOverride: 'every:300000', changedById: PAUL, version: 2 })
		);
	});

	it('refuses the second of two operators who read the same version, naming the version it read', async () => {
		const { service } = controlsOver({ jobId: JOB, paused: false, version: 1, tenantId: null });
		await service.change(JOB, pause(1, 'Marie pauses it'), MARIE);

		const refusal = await refusalOf(
			service.change(JOB, { paused: false, reason: 'Paul resumes it', version: 1 }, PAUL)
		);

		expect(refusal).toEqual({
			status: HttpStatus.CONFLICT,
			code: ApiErrorCode.ENTITY_VERSION_CONFLICT,
			details: { expectedVersion: 1, actualVersion: 2 }
		});
		expect(await service.findControl(JOB)).toEqual(
			expect.objectContaining({ paused: true, reason: 'Marie pauses it' })
		);
	});

	it('refuses a change against a version a job never controlled was at', async () => {
		const { service, repository } = controlsOver();

		const refusal = await refusalOf(service.change(JOB, pause(3), MARIE));

		expect(refusal).toEqual(
			expect.objectContaining({ status: HttpStatus.CONFLICT, details: { expectedVersion: 3, actualVersion: 0 } })
		);
		expect(repository.rows).toEqual([]);
	});

	it('refuses a change that loses the race between its read and its write', async () => {
		const { service, repository } = controlsOver({ jobId: JOB, paused: false, version: 1, tenantId: null });
		const update = repository.update.bind(repository);
		jest.spyOn(repository, 'update').mockImplementationOnce(async (criteria, patch) => {
			repository.rows[0].version = 2;
			return update(criteria, patch);
		});

		const refusal = await refusalOf(service.change(JOB, pause(1), PAUL));

		expect(refusal).toEqual(
			expect.objectContaining({ status: HttpStatus.CONFLICT, details: { expectedVersion: 1, actualVersion: 2 } })
		);
		expect(repository.rows[0]).toEqual(expect.objectContaining({ paused: false, version: 2 }));
	});

	it('refuses the second of two first changes made at once', async () => {
		const { service, repository } = controlsOver();
		jest.spyOn(repository, 'save').mockImplementationOnce(async () => {
			repository.seed({ jobId: JOB, paused: true, version: 1, tenantId: null });
			throw new UniqueViolation('duplicate key value violates unique constraint');
		});

		const refusal = await refusalOf(service.change(JOB, pause(0), PAUL));

		expect(refusal).toEqual(
			expect.objectContaining({ status: HttpStatus.CONFLICT, details: { expectedVersion: 0, actualVersion: 1 } })
		);
		expect(repository.rows).toHaveLength(1);
	});

	describe('schedule override', () => {
		it('refuses an override no job can run on before anything is read or written', async () => {
			const { service, repository } = controlsOver();
			const find = jest.spyOn(repository, 'find');

			const refusal = await refusalOf(
				service.change(JOB, { scheduleOverride: '61 * * * *', reason: 'Typo', version: 0 }, MARIE)
			);

			expect(refusal).toEqual(
				expect.objectContaining({ status: HttpStatus.BAD_REQUEST, code: ApiErrorCode.ADMIN_SCHEDULE_INVALID })
			);
			expect(find).not.toHaveBeenCalled();
			expect(repository.rows).toEqual([]);
		});

		it('stores an override trimmed, and clears it with null while the declared schedule stays', async () => {
			const { service } = controlsOver();
			const set = await service.change(
				JOB,
				{ scheduleOverride: ' 0 3 * * * ', reason: 'Nights', version: 0 },
				MARIE
			);

			const cleared = await service.change(
				JOB,
				{ scheduleOverride: null, reason: 'Back to normal', version: 1 },
				MARIE
			);

			expect(set.scheduleOverride).toBe('0 3 * * *');
			expect(cleared).toEqual(expect.objectContaining({ scheduleOverride: null, paused: false, version: 2 }));
		});
	});

	it('refuses a change that neither pauses, resumes nor reschedules', async () => {
		const { service } = controlsOver();

		const refusal = await refusalOf(service.change(JOB, { reason: 'Nothing', version: 0 }, MARIE));

		expect(refusal).toEqual(
			expect.objectContaining({ status: HttpStatus.BAD_REQUEST, code: ApiErrorCode.VALIDATION_REQUIRED_FIELD })
		);
	});
});
