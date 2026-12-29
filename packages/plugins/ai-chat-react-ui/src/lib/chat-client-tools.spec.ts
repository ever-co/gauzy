jest.mock('@gauzy/ui-core/core', () => ({
	AgentPageBridgeService: class AgentPageBridgeService {},
	AgentFormBridgeService: class AgentFormBridgeService {}
}));

import type { Injector } from '@angular/core';
import { AgentFormBridgeService, AgentPageBridgeService } from '@gauzy/ui-core/core';
import { executeClientTool } from './chat-client-tools';

describe('executeClientTool', () => {
	const openPage = jest.fn(async (path: string) => ({ success: true, url: path }));
	const readPage = jest.fn();
	const services = new Map<unknown, unknown>([
		[AgentPageBridgeService, { openPage }],
		[AgentFormBridgeService, { readPage }]
	]);
	const injector = { get: (token: unknown) => services.get(token) } as unknown as Injector;

	beforeEach(() => openPage.mockClear());

	it.each([
		'/sign-in/success?jwt=token&userId=1',
		'/auth/logout',
		'//host/auth/login',
		'/%61uth/logout',
		'/pages/../auth/logout',
		'/pages/%2e%2e%2fauth/logout',
		'/(auth/logout)',
		'https://app.example.com/sign-in/success?jwt=token',
		undefined
	])('does not open %s', async (path) => {
		await expect(executeClientTool(injector, 'open_page', { path })).rejects.toThrow('cannot open this page');
		expect(openPage).not.toHaveBeenCalled();
	});

	it.each([
		'/',
		'/pages/tasks/dashboard',
		'/pages/auth/users',
		'/pages/employees/edit/1?tab=rates',
		'pages/dashboard',
		'https://app.example.com/pages/tasks',
		'/ai-chat',
		'/downloads'
	])('still opens %s', async (path) => {
		const queryParams = { view: 'grid' };
		await executeClientTool(injector, 'open_page', { path, queryParams });
		expect(openPage).toHaveBeenCalledWith(path, queryParams);
	});

	it('reads a page without what is typed in its password fields', async () => {
		const field = (type: string, value: string) => ({ label: type, type, value, required: false });
		const form = { index: 0, title: 'Account', submitLabels: ['Save'] };
		const page = { url: '/pages/user', title: 'User' };
		const typed = [field('text', 'Marie'), field('password', 'typed-secret'), field('password', '')];
		readPage.mockReturnValue({ ...page, forms: [{ ...form, fields: typed }] });

		await expect(executeClientTool(injector, 'read_page', {})).resolves.toEqual({
			...page,
			forms: [{ ...form, fields: [typed[0], field('password', '(hidden)'), typed[2]] }]
		});
	});
});
