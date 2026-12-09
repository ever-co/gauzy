import { toolFailureForLog } from './tool-failure-log';

/**
 * A tool with private content logs only the tool and the kind of error. The kind is the error's class, as the code
 * names it: an error's `name` can be set at run time, from what the call was given.
 */
describe('toolFailureForLog', () => {
	const PRIVATE_TOOL = 'post_chat_message';

	it("logs the error's class, not a name the tool set from its arguments", () => {
		const leaky = new Error('posting failed');
		leaky.name = 'Hello Marie, the door code is 4711';

		expect(toolFailureForLog(PRIVATE_TOOL, leaky)).toEqual({
			tool: PRIVATE_TOOL,
			error: 'Error',
			message: '(not logged: private content)'
		});
		expect(JSON.stringify(toolFailureForLog(PRIVATE_TOOL, leaky))).not.toContain('4711');
	});

	it('logs a subclass by its class name, and a thrown value that is no error by its type', () => {
		class ChatPostRefusedError extends Error {}

		expect(toolFailureForLog(PRIVATE_TOOL, new ChatPostRefusedError('no'))).toMatchObject({
			error: 'ChatPostRefusedError'
		});
		expect(toolFailureForLog(PRIVATE_TOOL, 'door code 4711')).toMatchObject({ error: 'string' });
	});
});
