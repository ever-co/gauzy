/** This project's Jest setup compiles without `esModuleInterop`: the default import of `passport` would be undefined. */
jest.mock('passport', () => {
	const passport = jest.requireActual('passport');
	return Object.assign(Object.create(passport), { __esModule: true, default: passport });
});

import { FiverrStrategy } from './fiverr.strategy';

/** The strategy is built with `passReqToCallback`, so what it is handed holds the request: its code and its cookies. */
describe('FiverrStrategy.validate', () => {
	afterEach(() => jest.restoreAllMocks());

	it('writes nothing it is handed to the log', async () => {
		const written = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
			jest.spyOn(console, level).mockImplementation(() => undefined)
		);
		const configService = { get: () => undefined, apiConfigOptions: {} };
		const strategy = new FiverrStrategy(configService as never);
		const handed = { query: { code: 'the-sign-in-code' }, headers: { cookie: 'session=1' }, emails: [] };
		const done = jest.fn();

		await strategy.validate(handed, done);

		expect(done).toHaveBeenCalledWith(null, { emails: [] });
		const logged = written.flatMap((spy) => spy.mock.calls).flat();
		expect(logged).not.toContain(handed);
		expect(JSON.stringify(logged)).not.toContain('the-sign-in-code');
	});
});
