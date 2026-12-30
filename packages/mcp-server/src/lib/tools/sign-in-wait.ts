import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { authManager, signInWaitMs } from '../common/auth-manager';
import { registeredToolsOf } from './tool-groups';

/** What a registered tool runs: SDK >= 1.25 keeps it under `handler`, older releases under `callback` */
interface IRegisteredToolFunctions {
	handler?: unknown;
	callback?: unknown;
}

/** What the SDK hands a tool about the call itself */
interface IToolCallExtra {
	/** Aborted when the client cancels the call */
	signal?: AbortSignal;
}

/**
 * Waits for the sign-in in flight, as long as `signInWaitMs()` at most, and no longer once the call's signal is aborted:
 * not at all when it is aborted already. Leaves no listener on the signal.
 */
async function signInSettledUnlessCancelled(signal: AbortSignal | undefined): Promise<void> {
	if (signal?.aborted) {
		return;
	}
	if (!signal) {
		await authManager.whenSignInSettled(signInWaitMs());
		return;
	}
	let onAbort!: () => void;
	const cancelled = new Promise<void>((resolve) => (onAbort = resolve));
	signal.addEventListener('abort', onAbort, { once: true });
	try {
		await Promise.race([authManager.whenSignInSettled(signInWaitMs()), cancelled]);
	} finally {
		signal.removeEventListener('abort', onAbort);
	}
}

/**
 * Makes every tool registered on the server wait, before it runs, for the sign-in in flight whose session its caller
 * acts with: the one the server starts with (GAUZY_AUTO_LOGIN, GAUZY_API_TOKEN), or the caller's own.
 *
 * The API client already holds a request for that sign-in, but most tools read the tenant and the organization of the
 * signed-in user before they send anything. Called while the server was still signing in, such a tool answered
 * "Organization ID not available. Please ensure you are logged in", and the same call a few seconds later worked.
 *
 * The wait is bounded, and a tool then runs whatever the sign-in gave: without a session it answers as it does today.
 * A call cancelled during the wait ends it at once, and does not run.
 * Both ways a tool is called go through the function wrapped here: the SDK's own handler (stdio) and
 * `ExtendedMcpServer.invokeTool` (HTTP, WebSocket).
 */
export function holdToolsForSignIn(server: McpServer): void {
	const registered = registeredToolsOf(server) as Record<string, IRegisteredToolFunctions>;

	for (const tool of Object.values(registered)) {
		const key = typeof tool.handler === 'function' ? 'handler' : 'callback';
		const run = tool[key];
		if (typeof run !== 'function') {
			continue;
		}

		tool[key] = async function (this: unknown, ...args: unknown[]): Promise<unknown> {
			// The SDK gives the call's signal last, after the arguments when the tool takes any
			const extra = args[args.length - 1] as IToolCallExtra | undefined;
			await signInSettledUnlessCancelled(extra?.signal);

			// A call its client cancelled before or during the wait does not run: nobody reads its answer any more,
			// and it may write
			if (extra?.signal?.aborted) {
				throw new Error('The tool call was cancelled while the server was signing in');
			}

			return run.apply(this, args);
		};
	}
}
