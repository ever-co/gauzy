import * as Sentry from '@sentry/angular';
import { Client, ClientOptions, BaseTransportOptions } from '@sentry/core';
import { parseSentrySampleRate } from '@gauzy/ui-core/common';
import { environment } from '../environments/environment';
import { version } from '../../version';

/**
 * Initializes and configures the Sentry module.
 * @returns The configured Sentry instance.
 */
export function initializeSentry(): Client<ClientOptions<BaseTransportOptions>> {
	const sampleRate = parseSentrySampleRate(environment.SENTRY_TRACES_SAMPLE_RATE);

	return Sentry.init({
		// Sentry 11 replaced `sendDefaultPii` with `dataCollection`, whose defaults now send cookies, request and
		// response bodies, user info and more. This is the migration guide's "keep the v10 default" baseline, so the
		// upgrade collects nothing it did not collect before (and `attachStacktrace`, now true by default, stays off).
		// https://github.com/getsentry/sentry-javascript/blob/develop/MIGRATION.md
		dataCollection: {
			userInfo: false,
			cookies: false,
			httpHeaders: {
				request: { deny: ['forwarded', '-ip', 'remote-', 'via', '-user'] },
				response: { deny: ['forwarded', '-ip', 'remote-', 'via', '-user'] }
			},
			httpBodies: [],
			urlQueryParams: { deny: ['forwarded', '-ip', 'remote-', 'via', '-user'] },
			genAI: { inputs: false, outputs: false },
			databaseQueryData: false,
			queues: false,
			graphQL: { document: false, variables: false }
		},
		attachStacktrace: false,
		dsn: environment.SENTRY_DSN,
		environment: environment.production ? 'production' : 'development',
		debug: !environment.production,
		integrations: [
			// Registers and configures the Tracing integration,
			// which automatically instruments your application to monitor its
			// performance, including custom Angular routing instrumentation
			Sentry.browserTracingIntegration(),
			// Registers the Replay integration,
			// which automatically captures Session Replays
			Sentry.replayIntegration()
		],

		// Set `tracePropagationTargets` to control for which URLs distributed tracing should be enabled
		tracePropagationTargets: [
			'localhost',
			/^https:\/\/api\.gauzy\.co\/api/,
			/^https:\/\/apistage\.gauzy\.co\/api/,
			/^https:\/\/apidemo\.gauzy\.co\/api/
		],
		// The release identifier used when uploading respective source maps.
		release: 'gauzy@' + version,
		// Capture Replay for the configured share of all sessions,
		// plus for 100% of sessions with an error
		replaysSessionSampleRate: sampleRate,
		replaysOnErrorSampleRate: 1.0,

		// Set tracesSampleRate to 1.0 to capture 100%
		// of transactions for performance monitoring.
		// We recommend adjusting this value in production
		tracesSampleRate: sampleRate
	});
}
