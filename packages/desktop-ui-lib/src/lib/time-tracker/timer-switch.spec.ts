import {
	failedSwitch,
	failedSwitchNotice,
	reasonOf,
	shownStoppedBySwitch,
	switchScope,
	stoppedBySwitch,
	switchTimer,
	TimerSwitchError,
	TimerSwitchStage
} from './timer-switch';

describe('switchTimer', () => {
	const steps = (overrides: Partial<Parameters<typeof switchTimer>[0]> = {}) => {
		const order: string[] = [];
		const afterFailed = jest.fn();
		const run = () =>
			switchTimer({
				stop: async () => (order.push('stop'), 'previous'),
				between: async () => (order.push('between'), 'between'),
				start: async () => (order.push('start'), 'current'),
				after: [async () => order.push('today'), async () => order.push('selector')],
				afterFailed,
				...overrides
			});
		return { order, afterFailed, run };
	};
	const failing = (message: string) => async () => {
		throw new Error(message);
	};

	it('stops the running entry, then starts the next, then brings the rest up to date', async () => {
		const { order, run } = steps();

		await expect(run()).resolves.toEqual({ previous: 'previous', between: 'between', current: 'current' });
		expect(order).toEqual(['stop', 'between', 'start', 'today', 'selector']);
	});

	it('says nothing was stopped when the stop fails, and starts nothing', async () => {
		const { order, run } = steps({ stop: failing('Network error') });

		const error: TimerSwitchError = await run().catch((failure) => failure);

		expect(error).toBeInstanceOf(TimerSwitchError);
		expect(error.stage).toBe(TimerSwitchStage.NOT_STOPPED);
		expect(error.message).toBe('Network error');
		expect(order).toEqual([]);
	});

	it('says the running entry was stopped, and which, when the next one could not start', async () => {
		const { run } = steps({ start: failing('Network error') });

		await expect(run()).rejects.toMatchObject({
			stage: TimerSwitchStage.STOPPED,
			message: 'Network error',
			stopped: 'previous'
		});
	});

	it('says the running entry was stopped when what goes between the stop and the start fails', async () => {
		const { order, run } = steps({ between: failing('Callback failed') });

		await expect(run()).rejects.toMatchObject({ stage: TimerSwitchStage.STOPPED, stopped: 'previous' });
		expect(order).toEqual(['stop']);
	});

	it('sends no stop again for an entry an earlier switch stopped, and starts the next one after it', async () => {
		const { order, run } = steps({ stopped: 'stopped earlier' });

		await expect(run()).resolves.toEqual({ previous: 'stopped earlier', between: 'between', current: 'current' });
		expect(order).toEqual(['between', 'start', 'today', 'selector']);
	});

	it('stops the running entry first when no stopped entry is held (null)', async () => {
		const { order, run } = steps({ stopped: null });

		await expect(run()).resolves.toMatchObject({ previous: 'previous', current: 'current' });
		expect(order).toEqual(['stop', 'between', 'start', 'today', 'selector']);
	});

	it('still says that entry was stopped when the next one again could not start', async () => {
		const { order, run } = steps({ stopped: 'stopped earlier', start: failing('Network error') });

		await expect(run()).rejects.toMatchObject({ stage: TimerSwitchStage.STOPPED, stopped: 'stopped earlier' });
		expect(order).toEqual(['between']);
	});

	it('says nothing was stopped when no entry ran and the next one could not start', async () => {
		const { run } = steps({ stop: null, start: failing('Network error') });

		await expect(run()).rejects.toMatchObject({ stage: TimerSwitchStage.NOT_STOPPED });
	});

	it('keeps the next entry when a step after its start fails, reports it, and runs the next steps', async () => {
		const nextStep = jest.fn(async () => undefined);
		const { order, afterFailed, run } = steps({ after: [failing('Today could not be read'), nextStep] });

		await expect(run()).resolves.toMatchObject({ current: 'current' });
		expect(order).toEqual(['stop', 'between', 'start']);
		expect(nextStep).toHaveBeenCalledTimes(1);
		expect(afterFailed).toHaveBeenCalledWith(expect.objectContaining({ message: 'Today could not be read' }));
	});
});

describe('switchScope', () => {
	const signedIn = { organizationId: 'org-signed-in', tenantId: 'tenant-1' };

	it('takes the scope of the last synced interval', () => {
		const interval = {
			organizationId: 'org-1',
			tenantId: 'tenant-1',
			organizationContactId: 'client-1',
			projectId: 'p-1'
		};

		expect(switchScope(interval, { projectId: 'p-timer' }, signedIn)).toEqual(interval);
	});

	it("takes the timer's project and the organization signed in to before the first slot is uploaded", () => {
		expect(switchScope(null, { projectId: 'p-timer' }, signedIn)).toEqual({
			organizationId: 'org-signed-in',
			tenantId: 'tenant-1',
			organizationContactId: undefined,
			projectId: 'p-timer'
		});
	});
});

describe('reasonOf', () => {
	it("gives the server's message, the network's, or the error itself", () => {
		expect(reasonOf({ error: { message: 'Not Acceptable' } })).toBe('Not Acceptable');
		expect(reasonOf({ error: { message: ['a', 'b'] } })).toBe('a, b');
		expect(reasonOf(new Error('Network error'))).toBe('Network error');
		expect(reasonOf('offline')).toBe('offline');
	});

	it('says no reason was given for a failure without one', () => {
		expect(reasonOf(undefined)).toBe('no reason was given');
		expect(reasonOf(null)).toBe('no reason was given');
		expect(reasonOf({ status: 0 })).toBe('no reason was given');
		expect(reasonOf('timeout')).toBe('timeout');
	});
});

describe('failedSwitch', () => {
	const held = { id: 'stopped-earlier' };
	const stoppedNow = { id: 'stopped-now' };
	const onRun = (heldEntry: { id: string } | null, running = true) => ({ held: heldEntry, running, sameRun: true });

	it('is stopped, with the entry it stopped, when the next entry failed to start', () => {
		const error = new TimerSwitchError(TimerSwitchStage.STOPPED, new Error('offline'), stoppedNow);

		expect(failedSwitch(error, onRun(null))).toEqual({
			stopped: true,
			entry: stoppedNow,
			restoresSelection: false,
			settles: true
		});
		expect(failedSwitch(new TimerSwitchError(TimerSwitchStage.STOPPED, 'offline'), onRun(held))).toMatchObject({
			stopped: true,
			entry: held
		});
	});

	it('is nothing stopped when the stop failed, and shows the selection the timer runs on again', () => {
		const error = new TimerSwitchError(TimerSwitchStage.NOT_STOPPED, new Error('offline'));

		expect(failedSwitch(error, onRun(null))).toEqual({
			stopped: false,
			entry: null,
			restoresSelection: true,
			settles: true
		});
	});

	it('is still stopped, with the entry held, when a retry fails before it runs', () => {
		const preparation = new TypeError("Cannot read properties of null (reading 'taskId')");

		expect(failedSwitch(preparation, onRun(held))).toMatchObject({ stopped: true, entry: held });
		expect(failedSwitch(preparation, onRun(null))).toMatchObject({ stopped: false, entry: null });
	});

	it('keeps no entry when the timer did not run, and leaves it stopped', () => {
		const error = new TimerSwitchError(TimerSwitchStage.NOT_STOPPED, new Error('offline'));

		expect(failedSwitch(error, onRun(null, false))).toEqual({
			stopped: false,
			entry: null,
			restoresSelection: true,
			settles: true
		});
	});

	it('leaves nothing of its own once a stop landed during the switch', () => {
		const error = new TimerSwitchError(TimerSwitchStage.STOPPED, new Error('offline'), stoppedNow);

		// The timer stayed stopped: the failure settles it as stopped, and keeps no entry
		expect(failedSwitch(error, { held: null, running: false, sameRun: false })).toEqual({
			stopped: true,
			entry: null,
			restoresSelection: false,
			settles: true
		});
		// A newer run started meanwhile: its entry and its state stay, and the old switch's entry is not taken
		expect(failedSwitch(error, { held, running: true, sameRun: false })).toEqual({
			stopped: true,
			entry: held,
			restoresSelection: false,
			settles: false
		});
	});
});

describe('failedSwitchNotice', () => {
	it('says what the switch left, and asks to try again', () => {
		expect(failedSwitchNotice('offline', { stopped: true, running: true, sameRun: true })).toBe(
			'The previous entry was stopped and saved, but the new one could not start: offline. Try the switch again.'
		);
		expect(failedSwitchNotice('offline', { stopped: false, running: true, sameRun: true })).toBe(
			'The timer could not switch and goes on with the previous entry: offline. Try the switch again.'
		);
		expect(failedSwitchNotice('offline', { stopped: false, running: false, sameRun: true })).toBe(
			'The timer could not start: offline. Try again.'
		);
	});

	it('says the switch was dropped when the timer was stopped while it switched', () => {
		expect(failedSwitchNotice('offline', { stopped: true, running: false, sameRun: false })).toBe(
			'The timer was stopped while it switched, so the switch was dropped: offline.'
		);
	});
});

describe('stoppedBySwitch', () => {
	const held = { id: 'log-1' };

	it('gives the entry a failed switch stopped while the status read before the switch shows it running', () => {
		expect(stoppedBySwitch(held, { running: true, lastLog: { id: 'log-1' } })).toBe(held);
	});

	it('gives none when the status shows another entry running, or nothing running, or when no entry is held', () => {
		expect(stoppedBySwitch(held, { running: true, lastLog: { id: 'log-2' } })).toBeNull();
		expect(stoppedBySwitch(held, { running: false, lastLog: { id: 'log-1' } })).toBeNull();
		expect(stoppedBySwitch(held, undefined)).toBeNull();
		expect(stoppedBySwitch(null, { running: true, lastLog: { id: 'log-1' } })).toBeNull();
		expect(stoppedBySwitch({}, { running: true, lastLog: {} })).toBeNull();
	});
});

describe('shownStoppedBySwitch', () => {
	const held = { id: 'log-1' };

	it('gives the entry a failed switch stopped while the status shows it as the last entry, stopped', () => {
		expect(shownStoppedBySwitch(held, { running: false, lastLog: { id: 'log-1' } })).toBe(held);
	});

	it('gives none when the status shows an entry running, or another last entry, or when no entry is held', () => {
		expect(shownStoppedBySwitch(held, { running: true, lastLog: { id: 'log-1' } })).toBeNull();
		expect(shownStoppedBySwitch(held, { running: false, lastLog: { id: 'log-2' } })).toBeNull();
		expect(shownStoppedBySwitch(held, { running: false, lastLog: null })).toBeNull();
		expect(shownStoppedBySwitch(held, undefined)).toBeNull();
		expect(shownStoppedBySwitch(null, { running: false, lastLog: { id: 'log-1' } })).toBeNull();
		expect(shownStoppedBySwitch({}, { running: false, lastLog: {} })).toBeNull();
	});
});
