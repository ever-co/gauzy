import { isAiAgentsEnabled } from './ai-agents-enabled';

describe('isAiAgentsEnabled', () => {
	it('is on only for exactly "true"', () => {
		expect(isAiAgentsEnabled({ GAUZY_AI_AGENTS_ENABLED: 'true' })).toBe(true);
	});

	it.each([['TRUE'], ['True'], [' true'], ['true '], ['1'], ['yes'], ['on']])(
		'stays off for %p and reports it once, without repeating the value',
		(value) => {
			const warn = jest.fn();

			expect(isAiAgentsEnabled({ GAUZY_AI_AGENTS_ENABLED: value }, warn)).toBe(false);
			expect(warn).toHaveBeenCalledTimes(1);
			expect(warn).toHaveBeenCalledWith(
				'GAUZY_AI_AGENTS_ENABLED is neither "true" nor "false"; AI agents stay off (the default).'
			);
		}
	);

	it.each([[undefined], [''], ['false']])('stays off silently for %p', (value) => {
		const warn = jest.fn();

		expect(isAiAgentsEnabled({ GAUZY_AI_AGENTS_ENABLED: value }, warn)).toBe(false);
		expect(warn).not.toHaveBeenCalled();
	});

	it('reads the process environment by default', () => {
		const saved = process.env['GAUZY_AI_AGENTS_ENABLED'];
		try {
			delete process.env['GAUZY_AI_AGENTS_ENABLED'];
			expect(isAiAgentsEnabled()).toBe(false);
			process.env['GAUZY_AI_AGENTS_ENABLED'] = 'true';
			expect(isAiAgentsEnabled()).toBe(true);
		} finally {
			if (saved === undefined) {
				delete process.env['GAUZY_AI_AGENTS_ENABLED'];
			} else {
				process.env['GAUZY_AI_AGENTS_ENABLED'] = saved;
			}
		}
	});
});
