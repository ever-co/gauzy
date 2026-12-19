import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { authManager } from '../common/auth-manager';
import { environment } from '../environments/environment';
import { registeredToolsOf } from './tool-groups';

/** How long a tool waits for a sign-in in flight when API_TIMEOUT gives requests no time limit */
const DEFAULT_SIGN_IN_WAIT_MS = 30000;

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

/** A tool waits for the sign-in for as long as the request it then makes may take */
const signInWaitMs = (): number => {
	const timeout = Number(environment.apiTimeout);
	return timeout > 0 ? timeout : DEFAULT_SIGN_IN_WAIT_MS;
};

/**
 * Makes every tool registered on the server wait, before it runs, for the sign-in in flight whose session its caller
 * acts with: the one the server starts with (GAUZY_AUTO_LOGIN, GAUZY_API_TOKEN), or the caller's own.
 *
 * The API client already holds a request for that sign-in, but most tools read the tenant and the organization of the
 * signed-in user before they send anything. Called while the server was still signing in, such a tool answered
 * "Organization ID not available. Please ensure you are logged in", and the same call a few seconds later worked.
 *
 * The wait is bounded, and a tool then runs whatever the sign-in gave: without a session it answers as it does today.
 * A call cancelled during the wait does not run.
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
			await authManager.whenSignInSettled(signInWaitMs());

			// A call its client cancelled during the wait does not run: nobody reads its answer any more, and it
			// may write. The SDK gives the call's signal last, after the arguments when the tool takes any.
			const extra = args[args.length - 1] as IToolCallExtra | undefined;
			if (extra?.signal?.aborted) {
				throw new Error('The tool call was cancelled while the server was signing in');
			}

			return run.apply(this, args);
		};
	}
}
