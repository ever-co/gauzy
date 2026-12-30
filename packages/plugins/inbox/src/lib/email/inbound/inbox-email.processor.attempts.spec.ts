import { InboxEmailStatusEnum } from '@gauzy/contracts';
import { InboxEmailProcessor, MAX_PROCESS_ATTEMPTS, SWEEP_PROCESSING_AFTER_MS } from './inbox-email.processor';

/** A message whose processing ends the worker itself never reaches the retry count of a failure. */
describe('InboxEmailProcessor attempts', () => {
	function fixture(attemptCount: number, status = InboxEmailStatusEnum.PROCESSING) {
		const updatedAt = new Date(Date.now() - SWEEP_PROCESSING_AFTER_MS - 1000);
		const row = { id: 'e1', mailboxId: 'm1', tenantId: 't1', status, attemptCount, updatedAt };
		const query = {
			update: () => query,
			set: () => query,
			where: () => query,
			execute: async () => ({ affected: 1 })
		};
		const repository = { findOne: jest.fn(async () => row), createQueryBuilder: () => query };
		const processor = new InboxEmailProcessor(
			{ getRepository: () => repository } as never,
			null as never,
			null as never
		);
		const updateClaimed = jest.spyOn(processor as any, 'updateClaimed').mockResolvedValue(true);
		const load = jest.spyOn(processor as any, 'load').mockResolvedValue({});
		jest.spyOn(processor as any, 'apply').mockResolvedValue(InboxEmailStatusEnum.PROCESSED);
		return { processor, updateClaimed, load };
	}

	it('fails a message that was left half processed as often as it may be tried', async () => {
		const { processor, updateClaimed, load } = fixture(MAX_PROCESS_ATTEMPTS);

		await expect(processor.process('e1')).resolves.toBe(InboxEmailStatusEnum.FAILED);

		expect(load).not.toHaveBeenCalled();
		expect(updateClaimed).toHaveBeenCalledWith(
			'e1',
			MAX_PROCESS_ATTEMPTS + 1,
			expect.objectContaining({ status: InboxEmailStatusEnum.FAILED })
		);
	});

	it('still takes over a message whose worker stopped, while it has attempts left', async () => {
		const { processor, load } = fixture(MAX_PROCESS_ATTEMPTS - 1);
		await expect(processor.process('e1')).resolves.toBe(InboxEmailStatusEnum.PROCESSED);
		expect(load).toHaveBeenCalledTimes(1);
	});
});
