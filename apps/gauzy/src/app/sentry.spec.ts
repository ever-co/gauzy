import * as Sentry from '@sentry/angular';
import { environment } from '@gauzy/ui-config';
import { initializeSentry } from './sentry';

jest.mock('@sentry/angular', () => ({
	...jest.requireActual('@sentry/angular'),
	init: jest.fn(),
	// No Replay instance: `initializeSentry` patches the history of the page for a real one.
	replayIntegration: jest.fn(() => null)
}));

describe('initializeSentry', () => {
	const configured = environment.SENTRY_TRACES_SAMPLE_RATE;

	afterEach(() => {
		environment.SENTRY_TRACES_SAMPLE_RATE = configured;
		window.history.replaceState(null, '', '/');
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

	it.each([
		['the token of an emailed link', '/#/auth/reset-password?token=SECRET', 'token=[redacted]'],
		[
			'the token a provider sign-in returns with',
			'/#/sign-in/success?jwt=SECRET&userId=u1',
			'jwt=[redacted]&userId=u1'
		]
	])('sends a sampled page load without %s', async (_, url, redacted) => {
		window.history.replaceState(null, '', url);
		environment.SENTRY_TRACES_SAMPLE_RATE = '1';
		const sent: string[] = [];

		// The options of the app, given to the real SDK with a transport that keeps what would have been sent.
		initializeSentry();
		const [options] = jest.mocked(Sentry.init).mock.calls[0];
		const client = jest.requireActual<typeof Sentry>('@sentry/angular').init({
			...options,
			debug: false,
			dsn: 'https://public@sentry.example.com/1',
			transport: () => ({
				send: async (envelope) => {
					sent.push(JSON.stringify(envelope));
					return {};
				},
				flush: async () => true
			})
		});
		Sentry.getActiveSpan()?.end();
		await client?.flush();
		await client?.close();

		const spans = sent.filter((envelope) => envelope.includes('url.full'));
		expect(spans).not.toHaveLength(0);
		expect(spans.join()).toContain(redacted);
		expect(sent.join()).not.toContain('SECRET');
	});
});
