// Same module-boundary stubs as ai-chat.service.master-switch.spec.ts.
jest.mock('@gauzy/core', () => ({
	RequestContext: {
		currentUser: () => ({ name: 'Marie' }),
		currentUserId: () => 'user-1',
		currentTenantId: () => 'tenant-1',
		currentOrganizationId: () => 'organization-1',
		currentEmployeeId: () => null
	}
}));
jest.mock('./esm-loader', () => ({ loadAiSdk: jest.fn() }));
jest.mock('./tools/gauzy-api-client', () => ({ GauzyApiClient: class {} }));
jest.mock('./tools/gauzy-tools', () => ({
	buildGauzyTools: jest.fn(async () => ({ get_my_tasks: { description: 'server' } })),
	GAUZY_TOOLS_REQUIRING_APPROVAL: []
}));
jest.mock('./tools/client-tools', () => ({
	buildClientTools: jest.fn(async () => ({ read_page: { description: 'client' } })),
	CLIENT_TOOLS_REQUIRING_APPROVAL: []
}));
jest.mock('./tools/mcp-tools', () => ({
	createMcpTools: jest.fn(async () => ({ tools: { remote: { description: 'mcp' } }, close: jest.fn() }))
}));
jest.mock('./credentials/ai-provider-credential.service', () => ({ AiProviderCredentialService: class {} }));
jest.mock('./conversations/ai-chat-conversation.service', () => ({ AiChatConversationService: class {} }));

import type { Tool } from 'ai';
import { loadAiSdk } from './esm-loader';
import { AiChatService, IStreamChatArgs } from './ai-chat.service';
import { AiChatToolRegistry } from './tools/tool-registry';

/** Whichever plugin a tool comes from, and whether its result is new or from the history, the model gets it as data. */
describe('AiChatService tool results', () => {
	const convertToModelMessages = jest.fn(async (_messages: unknown, _options: { tools: Record<string, Tool> }) => []);
	const streamText = jest.fn((_options: { tools: Record<string, Tool>; toolApproval: Record<string, string> }) => ({
		stream: {}
	}));

	beforeEach(async () => {
		jest.spyOn(AiChatToolRegistry, 'resolveAll').mockResolvedValue({
			tools: { docs_search: { description: 'plugin' } },
			requireApproval: ['docs_search']
		} as never);
		(loadAiSdk as jest.Mock).mockResolvedValue({
			convertToModelMessages,
			streamText,
			isStepCount: jest.fn(),
			toUIMessageStream: jest.fn(),
			createUIMessageStream: jest.fn(),
			pipeUIMessageStreamToResponse: jest.fn()
		});
		const service = new AiChatService(null as never, null as never);
		(service as unknown as { resolveModel: unknown }).resolveModel = async () => ({ model: {} });
		await service.streamChat({
			messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] as IStreamChatArgs['messages'],
			authorizationHeader: 'Bearer token',
			response: {} as IStreamChatArgs['response']
		});
	});

	afterEach(() => jest.restoreAllMocks());

	it.each(['get_my_tasks', 'read_page', 'remote', 'docs_search'])('marks what %s returns as data', async (name) => {
		const sent = [streamText.mock.lastCall?.[0].tools, convertToModelMessages.mock.lastCall?.[1].tools];
		for (const tools of sent) {
			const output = await tools?.[name].toModelOutput?.({ toolCallId: 'c1', input: {}, output: 'text' } as never);
			expect(output).toEqual({
				type: 'text',
				value: `<tool_result tool="${name}" untrusted="true">\ntext\n</tool_result>`
			});
		}
	});

	it('still asks for approval of the remote tools and of the contributed ones that need it', () => {
		expect(streamText.mock.lastCall?.[0].toolApproval).toEqual({
			remote: 'user-approval',
			docs_search: 'user-approval'
		});
	});
});
