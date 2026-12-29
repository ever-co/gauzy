import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { authManager } from '../common/auth-manager';
import { registerProductTools } from './products';

const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const TENANT = '00000000-0000-4000-8000-000000000001';
const PRODUCT = '00000000-0000-4000-8000-000000000101';

type ToolCallback = (args: Record<string, unknown>) => Promise<unknown>;
type RegisteredTool = { inputSchema: z.ZodType<Record<string, unknown>>; callback: ToolCallback };

async function call(name: string, args: Record<string, unknown>) {
	const tools = new Map<string, RegisteredTool>();
	const server = {
		registerTool: (tool: string, config: { inputSchema: RegisteredTool['inputSchema'] }, callback: ToolCallback) =>
			tools.set(tool, { inputSchema: config.inputSchema, callback })
	};
	registerProductTools(server as never);
	const tool = tools.get(name) as RegisteredTool;
	return tool.callback(tool.inputSchema.parse(args));
}

/** A language code is free text: it stays one part of the route, so a product tool reads products only. */
describe('product tools: the language of a translation', () => {
	beforeEach(() => {
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ organizationId: ORGANIZATION, tenantId: TENANT });
	});

	afterEach(() => jest.restoreAllMocks());

	it.each([
		['get_products_translated', {}, '/api/products/local/'],
		['get_product_translated', { id: PRODUCT }, '/api/products/local/']
	])('%s keeps it in its own part of the route', async (name, args, route) => {
		const get = jest.spyOn(apiClient, 'get').mockResolvedValue({ items: [], total: 0 } as never);
		await call(name, { ...args, langCode: '../../employee?x=' });
		expect(String(get.mock.calls[0]?.[0])).toContain(`${route}..%2F..%2Femployee%3Fx%3D`);

		get.mockClear();
		await call(name, { ...args, langCode: 'pt-BR' });
		expect(String(get.mock.calls[0]?.[0])).toContain(`${route}pt-BR`);
	});
});
