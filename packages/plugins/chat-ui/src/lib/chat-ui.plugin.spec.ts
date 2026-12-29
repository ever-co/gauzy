import { Component, Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { NavigationBuilderService, NavMenuBuilderService } from '@gauzy/ui-core/core';
import { CHAT_HEADER_ACTION_ID, CHAT_LINK, CHAT_NAV_BEFORE, CHAT_NAV_ID, CHAT_SEARCH_PATH, CHAT_THREADS_PATH, CHAT_UNREADS_PATH } from './chat-ui.constants';
import { CHAT_CHILD_ROUTES, CHAT_PAGE_ROUTE, CHAT_VIEW_ROUTES, ChatUiPlugin, registerChatEntryPoints } from './chat-ui.plugin';
import { ChatAvailabilityService } from './services/chat-availability.service';
import { ChatUnreadService } from './services/chat-unread.service';

describe('ChatUiPlugin', () => {
	function injectorWith(available: BehaviorSubject<boolean>) {
		const nav = { addNavMenuSection: jest.fn() };
		const header = { registerHeaderAction: jest.fn(), removeHeaderAction: jest.fn() };
		const availability = { available$: available.asObservable() as unknown as ChatAvailabilityService['available$'] };
		const unread = { start: jest.fn(), navBadge: jest.fn(() => ({ text: '3', label: 'Chat: 3 unread' })) };
		const injector = Injector.create({
			providers: [
				{ provide: NavMenuBuilderService, useValue: nav },
				{ provide: NavigationBuilderService, useValue: header },
				{ provide: ChatAvailabilityService, useValue: availability },
				{ provide: ChatUnreadService, useValue: unread }
			]
		});
		return { injector, nav, header, unread };
	}

	it('registers the page route for CHAT_VIEW with its views', () => {
		expect(CHAT_PAGE_ROUTE.path).toBe('chat');
		expect(CHAT_PAGE_ROUTE.location).toBe('page-sections');
		expect((CHAT_PAGE_ROUTE.data as { permissions: { only: PermissionsEnum[] } }).permissions.only).toEqual([PermissionsEnum.CHAT_VIEW]);
		// One page route above componentless views, so switching views keeps the page (and its sidebar) alive.
		expect(CHAT_CHILD_ROUTES).toHaveLength(1);
		expect(CHAT_CHILD_ROUTES[0].path).toBe('');
		expect(CHAT_CHILD_ROUTES[0].loadComponent).toBeDefined();
		expect(CHAT_CHILD_ROUTES[0].children).toBe(CHAT_VIEW_ROUTES);
		expect(CHAT_VIEW_ROUTES.map((route) => route.path)).toEqual([
			'',
			CHAT_UNREADS_PATH,
			CHAT_THREADS_PATH,
			CHAT_SEARCH_PATH,
			':conversationId/m/:messageId',
			':conversationId'
		]);
		expect(CHAT_VIEW_ROUTES.every((route) => !route.component && !route.loadComponent)).toBe(true);
		expect(CHAT_VIEW_ROUTES.map((route) => route.data?.['view'] ?? null)).toEqual([null, 'unreads', 'threads', 'search', null, null]);
		expect(ChatUiPlugin.id).toBe('chat');
		expect(ChatUiPlugin.translationNamespace).toBe('CHAT');
		expect(ChatUiPlugin.routes).toEqual([CHAT_PAGE_ROUTE]);
	});

	it('opens the search by its name and a message by its permalink, never as a conversation called "search"', async () => {
		@Component({ template: '' })
		class PageStub {}
		TestBed.configureTestingModule({ providers: [provideRouter([{ path: 'pages/chat', component: PageStub, children: CHAT_VIEW_ROUTES }])] });
		const router = TestBed.inject(Router);
		const activeAt = async (url: string) => {
			await router.navigateByUrl(url);
			const view = router.routerState.snapshot.root.firstChild?.firstChild;
			return { view: view?.data['view'] ?? null, params: view?.params };
		};
		expect(await activeAt('/pages/chat/search?q=invoice')).toEqual({ view: 'search', params: {} });
		expect(await activeAt('/pages/chat/c1/m/m1')).toEqual({ view: null, params: { conversationId: 'c1', messageId: 'm1' } });
		expect(await activeAt('/pages/chat/c1')).toEqual({ view: null, params: { conversationId: 'c1' } });
	});

	it('adds the nav entry and the badge once the chat is served, and hides them when it is not', () => {
		const available = new BehaviorSubject<boolean>(false);
		const { injector, nav, header } = injectorWith(available);
		const subscription = registerChatEntryPoints(injector);
		expect(nav.addNavMenuSection).not.toHaveBeenCalled();
		expect(header.registerHeaderAction).not.toHaveBeenCalled();

		available.next(true);
		expect(nav.addNavMenuSection).toHaveBeenCalledTimes(1);
		const [section, before] = nav.addNavMenuSection.mock.calls[0] as [{ id: string; link: string; data: { hide: () => boolean } }, string];
		expect(section.id).toBe(CHAT_NAV_ID);
		expect(section.link).toBe(CHAT_LINK);
		expect(section.data.hide()).toBe(false);
		expect(before).toBe(CHAT_NAV_BEFORE);
		expect(header.registerHeaderAction).toHaveBeenCalledWith(expect.objectContaining({ id: CHAT_HEADER_ACTION_ID }));

		available.next(false);
		expect(nav.addNavMenuSection).toHaveBeenCalledTimes(2);
		expect(section.data.hide()).toBe(true);
		expect(header.removeHeaderAction).toHaveBeenCalledWith(CHAT_HEADER_ACTION_ID);

		subscription.unsubscribe();
	});

	it('shows the unread count on the nav entry, and reads it only where the chat is served', () => {
		const available = new BehaviorSubject<boolean>(false);
		const { injector, nav, unread } = injectorWith(available);
		const subscription = registerChatEntryPoints(injector);
		expect(unread.start).not.toHaveBeenCalled();

		available.next(true);
		expect(unread.start).toHaveBeenCalled();
		const [section] = nav.addNavMenuSection.mock.calls[0] as [{ data: { badge: () => unknown } }];
		expect(section.data.badge()).toEqual({ text: '3', label: 'Chat: 3 unread' });

		available.next(false);
		expect(section.data.badge()).toBeNull();

		subscription.unsubscribe();
	});
});
