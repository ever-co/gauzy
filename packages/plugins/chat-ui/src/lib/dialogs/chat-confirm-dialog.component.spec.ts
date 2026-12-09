// The ui-core barrel boots half the app (and needs packages this spec does not): what the chat names from it is doubled.
jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {}, ToastrService: class ToastrService {} }));
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NbDialogRef, NbThemeModule } from '@nebular/theme';
import { NEVER, of, Subject, throwError } from 'rxjs';
import { ChatMessageKindEnum, IChatMessageWithRelations } from '@gauzy/contracts';
import { ChatPresenceService } from '../services/chat-presence.service';
import { ChatConfirmContext, ChatConfirmDialogComponent, deleteMessageConfirm } from './chat-confirm-dialog.component';

const ANNA = { employeeId: 'e1', userId: 'u1', name: 'Anna', imageUrl: null };
const PEOPLE = { byEmployee: new Map([['e1', ANNA]]), byUser: new Map([['u1', ANNA]]), list: [ANNA] };
const message = (extra: Partial<IChatMessageWithRelations> = {}) =>
	({
		id: 'm1',
		conversationId: 'c1',
		kind: ChatMessageKindEnum.MESSAGE,
		authorEmployeeId: 'e1',
		body: 'Ship the   release\ntoday',
		replyCount: 0,
		createdAt: new Date('2026-12-04T10:00:00Z'),
		...extra
	}) as IChatMessageWithRelations;

describe('deleteMessageConfirm', () => {
	const remove = () => of({});

	it('shows the message as the conversation does: who wrote it, when, and its text on one line', () => {
		const context = deleteMessageConfirm(message(), PEOPLE, new Map(), remove);
		expect(context.preview).toMatchObject({ person: ANNA, name: 'Anna', text: 'Ship the release today' });
		expect(context.danger).toBe(true);
		expect(context.notes).toEqual([]);
	});

	it("names a message's files when it holds no text", () => {
		const context = deleteMessageConfirm(message({ body: '', attachmentIds: ['d1', 'd2'], attachmentNames: 'plan.pdf\nlogo.png' }), PEOPLE, new Map(), remove);
		expect(context.preview?.text).toBe('plan.pdf, logo.png');
		expect(context.notes?.map((note) => [note.key, note.params?.['count']])).toEqual([['CHAT.MESSAGE.DELETE_FILES_MANY', 2]]);
	});

	it('says what its deletion does besides: replies stay, task cards leave (the tasks stay), it leaves the pins', () => {
		const context = deleteMessageConfirm(
			message({ replyCount: 3, taskReferences: [{ taskId: 't1' }] as never, pinnedAt: new Date() }),
			PEOPLE,
			new Map(),
			remove
		);
		expect(context.notes?.map((note) => note.key)).toEqual(['CHAT.MESSAGE.DELETE_REPLIES_MANY', 'CHAT.MESSAGE.DELETE_TASKS_ONE', 'CHAT.MESSAGE.DELETE_PINNED']);
		// A reply roots no thread of its own.
		expect(deleteMessageConfirm(message({ threadRootId: 'r1', replyCount: 2 }), PEOPLE, new Map(), remove).notes).toEqual([]);
	});
});

describe('ChatConfirmDialogComponent', () => {
	let fixture: ComponentFixture<ChatConfirmDialogComponent>;
	let close: jest.Mock;
	let backdrop$: Subject<MouseEvent>;

	beforeEach(async () => {
		close = jest.fn();
		backdrop$ = new Subject();
		await TestBed.configureTestingModule({
			imports: [ChatConfirmDialogComponent, NbThemeModule.forRoot()],
			providers: [
				{ provide: NbDialogRef, useValue: { close, onBackdropClick: backdrop$ } },
				{ provide: ChatPresenceService, useValue: { presenceOf: () => 'offline', watch: () => NEVER } }
			]
		}).compileComponents();
		fixture = TestBed.createComponent(ChatConfirmDialogComponent);
	});

	const open = (context: ChatConfirmContext) => {
		fixture.componentInstance.context = context;
		fixture.detectChanges();
	};
	const element = () => fixture.nativeElement as HTMLElement;
	const ok = () => element().querySelector('[data-test="chat-confirm-ok"]') as HTMLButtonElement;

	it('runs the action from the dialog, held still while it runs, and closes confirmed once it is done', () => {
		const removed = new Subject<unknown>();
		open(deleteMessageConfirm(message(), PEOPLE, new Map(), () => removed));
		expect(element().querySelector('[data-test="chat-confirm-preview"]')?.textContent).toContain('Ship the release today');
		ok().click();
		fixture.detectChanges();
		expect(ok().disabled).toBe(true);
		expect(close).not.toHaveBeenCalled();
		removed.next({});
		expect(close).toHaveBeenCalledWith(true);
	});

	it('stays open and says why when the action fails, so it can be tried again', () => {
		const run = jest.fn().mockReturnValueOnce(throwError(() => ({ status: 403, error: { message: 'Only the author may delete it.' } }))).mockReturnValue(of({}));
		open(deleteMessageConfirm(message(), PEOPLE, new Map(), run));
		ok().click();
		fixture.detectChanges();
		expect(close).not.toHaveBeenCalled();
		expect(element().querySelector('[data-test="chat-confirm-error"]')?.textContent).toContain('Only the author may delete it.');
		expect(ok().disabled).toBe(false);
		ok().click();
		expect(close).toHaveBeenCalledWith(true);
	});

	it('stays open on Escape or a click beside it while the action runs, so its answer is not lost', () => {
		const removed = new Subject<unknown>();
		open(deleteMessageConfirm(message(), PEOPLE, new Map(), () => removed));
		ok().click();
		fixture.detectChanges();
		document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape' }));
		backdrop$.next(new MouseEvent('click'));
		expect(close).not.toHaveBeenCalled();
		removed.next({});
		expect(close).toHaveBeenCalledWith(true);
	});

	it('closes unconfirmed on Escape or a click beside it when nothing runs', () => {
		open(deleteMessageConfirm(message(), PEOPLE, new Map(), () => of({})));
		document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape' }));
		expect(close).toHaveBeenLastCalledWith(false);
		close.mockClear();
		backdrop$.next(new MouseEvent('click'));
		expect(close).toHaveBeenLastCalledWith(false);
	});

	it('closes unconfirmed on cancel', () => {
		open(deleteMessageConfirm(message(), PEOPLE, new Map(), () => of({})));
		(element().querySelector('[data-test="chat-confirm-cancel"]') as HTMLButtonElement).click();
		expect(close).toHaveBeenCalledWith(false);
	});
});
