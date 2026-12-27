import * as Sentry from '@sentry/angular';
import { environment } from '@gauzy/ui-config';
import { initializeSentry } from './sentry';

jest.mock('@sentry/angular', () => ({
	init: jest.fn(),
	browserTracingIntegration: jest.fn(),
	// No Replay instance: `initializeSentry` patches the history of the page for a real one.
	replayIntegration: jest.fn(() => null)
}));

describe('initializeSentry', () => {
	const configured = environment.SENTRY_TRACES_SAMPLE_RATE;

	afterEach(() => {
		environment.SENTRY_TRACES_SAMPLE_RATE = configured;
		jest.clearAllMocks();
	});

	it.each([
		['0.1', 0.1],
		['0', 0],
		['', 0.01],
		['DOCKER_SENTRY_TRACES_SAMPLE_RATE', 0.01]
	])('samples transactions and sessions configured as %j at %d', (value, rate) => {
		environment.SENTRY_TRACES_SAMPLE_RATE = value;

		initializeSentry();

		expect(Sentry.init).toHaveBeenCalledWith(
			expect.objectContaining({ tracesSampleRate: rate, replaysSessionSampleRate: rate })
		);
	});
});
