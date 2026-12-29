import { AsyncPipe } from '@angular/common';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { NbMenuService } from '@nebular/theme';
import { provideTranslateService } from '@ngx-translate/core';
import { EMPTY, of } from 'rxjs';
import { IUser, IUserSigninWorkspaceResponse } from '@gauzy/contracts';
import { AuthService, Store, ToastrService, WorkspaceResetService } from '@gauzy/ui-core/core';
import { WorkspacesComponent } from './workspaces.component';

const USER_DEBOUNCE_MS = 100;
const NOTICE = 'ngx-email-verification-notice';

/**
 * An invited person's list holds the inviting workspace only, until they confirm their address. The list says so, and is
 * read again each time it opens, so a confirmation made in the e-mail shows without a reload.
 */
describe('WorkspacesComponent, a list that waits for the address to be confirmed', () => {
	const user = { id: 'marie', tenantId: 'inviter', email: 'marie@example.com', isEmailVerified: true } as IUser;
	let store: Store;
	let getUserWorkspaces: jest.Mock;

	const listOf = (tenantIds: string[], rest: Partial<IUserSigninWorkspaceResponse> = {}) =>
		of({
			workspaces: tenantIds.map((id) => ({ user: { tenant: { id, name: id } }, token: 'token' })),
			total_workspaces: tenantIds.length,
			...rest
		} as unknown as IUserSigninWorkspaceResponse);

	const awaiting = { awaitsAddressConfirmation: true, canSendConfirmationLink: true };

	/** Opens the list, as the menu does: a new component each time. */
	function open(): ComponentFixture<WorkspacesComponent> {
		const fixture = TestBed.createComponent(WorkspacesComponent);
		fixture.detectChanges();
		tick(USER_DEBOUNCE_MS);
		fixture.detectChanges();
		return fixture;
	}

	const hasNotice = (fixture: ComponentFixture<WorkspacesComponent>) =>
		fixture.nativeElement.querySelector(NOTICE) !== null;

	beforeEach(() => {
		getUserWorkspaces = jest.fn();
		TestBed.configureTestingModule({
			declarations: [WorkspacesComponent],
			imports: [AsyncPipe],
			schemas: [NO_ERRORS_SCHEMA],
			providers: [
				provideTranslateService(),
				{ provide: AuthService, useValue: { getUserWorkspaces } },
				{ provide: ToastrService, useValue: { danger: jest.fn() } },
				{ provide: WorkspaceResetService, useValue: {} },
				{ provide: NbMenuService, useValue: { onItemClick: () => EMPTY } }
			]
		});
		store = TestBed.inject(Store);
		store.clear();
		store.user = user;
	});

	it('asks for the confirmation, and lists every workspace the next time it opens after it', fakeAsync(() => {
		getUserWorkspaces.mockReturnValueOnce(listOf(['inviter'], awaiting));
		const first = open();
		expect(hasNotice(first)).toBe(true);
		first.destroy();

		getUserWorkspaces.mockReturnValueOnce(listOf(['inviter', 'home']));
		const second = open();
		expect(getUserWorkspaces).toHaveBeenCalledTimes(2);
		expect(hasNotice(second)).toBe(false);
		expect(store.workspaces.map(({ id }) => id)).toEqual(['inviter', 'home']);
	}));

	it('asks nothing while no link can be sent, and asks the next time it opens once one can', fakeAsync(() => {
		getUserWorkspaces.mockReturnValueOnce(listOf(['inviter'], { ...awaiting, canSendConfirmationLink: false }));
		const first = open();
		expect(hasNotice(first)).toBe(false);
		first.destroy();

		getUserWorkspaces.mockReturnValueOnce(listOf(['inviter'], awaiting));
		expect(hasNotice(open())).toBe(true);
	}));

	it('still asks after a workspace was added to the list, and keeps no token of the answer', fakeAsync(() => {
		getUserWorkspaces.mockReturnValueOnce(listOf(['inviter'], awaiting));
		const fixture = open();

		store.setWorkspaces([...store.workspaces, { id: 'added', name: 'added' } as never], 'added');
		fixture.detectChanges();

		expect(hasNotice(fixture)).toBe(true);
		expect(store.workspacesConfirmation).toEqual(awaiting);
	}));

	it('reads a complete list once', fakeAsync(() => {
		getUserWorkspaces.mockReturnValue(listOf(['inviter']));
		const first = open();
		expect(hasNotice(first)).toBe(false);
		first.destroy();

		open();
		expect(getUserWorkspaces).toHaveBeenCalledTimes(1);
	}));
});
