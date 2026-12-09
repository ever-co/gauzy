import { SCHEDULER_NODE_ID_MAX_LENGTH, schedulerNodeId } from './scheduler-node-id';

/**
 * The name the runner records on every attempt, which a process reporting on itself elsewhere must state the same.
 */
describe('schedulerNodeId', () => {
	const saved = { HOSTNAME: process.env['HOSTNAME'], COMPUTERNAME: process.env['COMPUTERNAME'] };

	const restore = (key: keyof typeof saved) => {
		if (saved[key] === undefined) {
			delete process.env[key];
			return;
		}
		process.env[key] = saved[key];
	};

	afterEach(() => {
		restore('HOSTNAME');
		restore('COMPUTERNAME');
	});

	it('names the host and the process', () => {
		process.env['HOSTNAME'] = 'worker-7c9f';

		expect(schedulerNodeId()).toBe(`worker-7c9f:${process.pid}`);
	});

	it('falls back to the Windows host name, then to an unknown host', () => {
		delete process.env['HOSTNAME'];
		process.env['COMPUTERNAME'] = 'ACME-BUILD';

		expect(schedulerNodeId()).toBe(`ACME-BUILD:${process.pid}`);

		delete process.env['COMPUTERNAME'];

		expect(schedulerNodeId()).toBe(`unknown-host:${process.pid}`);
	});

	it('cuts a host name too long for the columns short, and keeps the process id whole', () => {
		process.env['HOSTNAME'] = 'h'.repeat(300);

		const nodeId = schedulerNodeId();

		expect(nodeId).toHaveLength(SCHEDULER_NODE_ID_MAX_LENGTH);
		expect(nodeId).toMatch(new RegExp(`^h+~[0-9a-f]{12}:${process.pid}$`));
		expect(schedulerNodeId()).toBe(nodeId);
	});

	it('keeps two long host names apart that differ only past the cut', () => {
		process.env['HOSTNAME'] = `${'h'.repeat(126)}x`;
		const first = schedulerNodeId();
		process.env['HOSTNAME'] = `${'h'.repeat(126)}y`;
		const second = schedulerNodeId();

		expect(first).toHaveLength(SCHEDULER_NODE_ID_MAX_LENGTH);
		expect(second).toHaveLength(SCHEDULER_NODE_ID_MAX_LENGTH);
		expect(first).not.toBe(second);
	});

	it('leaves a name that fits exactly as it is', () => {
		const pid = `:${process.pid}`;
		process.env['HOSTNAME'] = 'h'.repeat(SCHEDULER_NODE_ID_MAX_LENGTH - pid.length);

		expect(schedulerNodeId()).toBe(`${process.env['HOSTNAME']}${pid}`);
	});
});
