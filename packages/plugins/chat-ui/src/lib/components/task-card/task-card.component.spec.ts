// The ui-core barrel boots half the app (and needs packages this spec does not): what the card names from it is doubled.
jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { NbSelectComponent, NbThemeModule } from '@nebular/theme';
import { NEVER, of, Subject, throwError } from 'rxjs';
import { IChatTaskUpdateResult, PermissionsEnum } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';
import { ChatTaskSummary } from '../../chat-tasks';
import { ChatPresenceService } from '../../services/chat-presence.service';
import { ChatTasksService } from '../../services/chat-tasks.service';
import { ChatUiService } from '../../services/chat-ui.service';
import { TaskCardComponent } from './task-card.component';

const person = (employeeId: string, name: string) => ({ employeeId, userId: `u-${employeeId}`, name, imageUrl: null });
const PEOPLE = {
	byEmployee: new Map([['e1', person('e1', 'Anna')], ['e2', person('e2', 'Ben')]]),
	byUser: new Map(),
	list: [person('e1', 'Anna'), person('e2', 'Ben')]
};
const TASK: ChatTaskSummary = { id: 't1', key: 'GZ-7', title: 'Fix login', status: 'Open', statusId: 's1', priority: 'high', assigneeIds: ['e1'], projectId: 'p1', organizationId: 'o1' };

describe('TaskCardComponent', () => {
	let fixture: ComponentFixture<TaskCardComponent>;
	let granted: Set<string>;
	let updateTask: jest.Mock;
	let tasks: { statusChoices: jest.Mock; reload: jest.Mock };

	beforeEach(async () => {
		granted = new Set<string>([PermissionsEnum.ORG_TASK_EDIT]);
		updateTask = jest.fn(() => of({ task: { id: 't1' }, events: [] } as unknown as IChatTaskUpdateResult));
		tasks = {
			statusChoices: jest.fn(() => of([{ name: 'Open', id: 's1' }, { name: 'Done', id: 's2' }])),
			reload: jest.fn(() => of(TASK))
		};
		await TestBed.configureTestingModule({
			imports: [TaskCardComponent, NbThemeModule.forRoot()],
			providers: [
				{ provide: ChatUiService, useValue: { updateTask } },
				{ provide: ChatTasksService, useValue: tasks },
				{ provide: Store, useValue: { hasPermission: (permission: string) => granted.has(permission) } },
				{ provide: ChatPresenceService, useValue: { presenceOf: () => 'offline', watch: () => NEVER } }
			]
		}).compileComponents();
		fixture = TestBed.createComponent(TaskCardComponent);
		fixture.componentRef.setInput('messageId', 'm1');
		fixture.componentRef.setInput('taskId', 't1');
		fixture.componentRef.setInput('people', PEOPLE);
		fixture.componentRef.setInput('summary', TASK);
		fixture.componentRef.setInput('editable', true);
		fixture.detectChanges();
	});

	const element = (): HTMLElement => fixture.nativeElement;
	const select = (test: string): NbSelectComponent | null =>
		fixture.debugElement.query(By.css(`nb-select[data-test="${test}"]`))?.componentInstance ?? null;
	const optionValues = (test: string): unknown[] => select(test)?.options.map((option) => option.value) ?? [];
	/** A pick in the list, as the select answers it (a multiple select answers the whole selection). */
	function pick(test: string, value: string | string[]): void {
		(select(test) as NbSelectComponent).selectedChange.emit(value);
		fixture.detectChanges();
	}

	it('shows the task and opens it, its key and title on the link', () => {
		const link = element().querySelector('a.task-main') as HTMLAnchorElement;
		expect(link.getAttribute('href')).toContain('t1');
		expect(link.textContent).toContain('GZ-7');
		expect(link.textContent).toContain('Fix login');
	});

	it('shows what else the task holds: its type, project, description, due date, estimate, size and assignees', () => {
		fixture.componentRef.setInput('summary', {
			...TASK,
			issueType: 'Bug',
			projectName: 'Website',
			description: 'The login page loops.',
			dueDate: '2020-01-15T00:00:00.000Z',
			estimate: 9000,
			size: 'medium',
			assigneeIds: ['e1', 'e2']
		});
		fixture.detectChanges();
		const text = (test: string) => element().querySelector(`[data-test="${test}"]`)?.textContent?.trim() ?? '';
		expect(text('task-meta')).toContain('Bug');
		expect(text('task-meta')).toContain('Website');
		expect(text('task-description')).toBe('The login page loops.');
		expect(text('task-due')).toContain('2020');
		// Past its date and not resolved: overdue.
		expect(element().querySelector('[data-test="task-due"]')?.classList).toContain('overdue');
		expect(text('task-estimate')).toBe('2h 30m');
		expect(text('task-size')).toBe('medium');
		expect(element().querySelectorAll('[data-test="task-faces"] ngx-chat-person-avatar').length).toBe(2);
		expect(element().querySelector('[data-test="task-faces"]')?.getAttribute('title')).toBe('Anna, Ben');
	});

	it("draws the status as the task page's tag, tinted with its record's colour", () => {
		tasks.statusChoices.mockReturnValue(of([{ name: 'Open', id: 's1', color: '#1e40af' }, { name: 'in-progress', id: 's2', color: '#fde68a' }]));
		fixture.componentRef.setInput('summary', { ...TASK });
		fixture.detectChanges();
		const tag = element().querySelector('[data-test="task-status"] [data-test="task-status-tag"]') as HTMLElement;
		// The name as the task page writes it, as stored.
		expect(tag.textContent?.trim()).toBe('Open');
		expect(tag.style.getPropertyValue('--status-color')).toBe('#1e40af');

		// A status the list does not hold: the task's own record colours it; to a reader who cannot change it, in the facts.
		granted.clear();
		fixture.componentRef.setInput('summary', { ...TASK, status: 'ready-for-review', statusColor: '#fde68a' });
		fixture.detectChanges();
		const shown = element().querySelector('.task-status [data-test="task-status-tag"]') as HTMLElement;
		expect(shown.textContent?.trim()).toBe('ready-for-review');
		expect(shown.style.getPropertyValue('--status-color')).toBe('#fde68a');
	});

	it('shows no facts line for a task without any', () => {
		fixture.componentRef.setInput('summary', { ...TASK, assigneeIds: [] });
		fixture.detectChanges();
		expect(element().querySelector('[data-test="task-facts"]')).toBeNull();
		expect(element().querySelector('[data-test="task-description"]')).toBeNull();
	});

	it("offers the project's statuses, the priorities and the people to a reader who may change tasks", () => {
		expect(tasks.statusChoices).toHaveBeenCalledWith(TASK);
		expect(optionValues('task-status')).toEqual(['Open', 'Done']);
		expect(select('task-status')?.selected).toBe('Open');
		expect(select('task-priority')?.selected).toBe('high');
		expect(optionValues('task-assignee')).toEqual(['e1', 'e2']);
		expect(select('task-assignee')?.selected).toEqual(['e1']);
		expect(element().querySelector('[data-test="task-assignee"]')?.textContent).toContain('CHAT.TASKS.ASSIGNED');
	});

	it('changes the status with its record, then reads the whole task again (the answer may lack its assignees)', () => {
		pick('task-status', 'Done');
		expect(updateTask).toHaveBeenCalledWith('m1', 't1', { status: 'Done', taskStatusId: 's2' });
		expect(tasks.reload).toHaveBeenCalledWith('t1');
	});

	it('takes no other change until the task was read again, so an assignee pick sends the stored list', () => {
		const read = new Subject<ChatTaskSummary>();
		tasks.reload.mockReturnValueOnce(read);
		pick('task-status', 'Done');
		expect(select('task-assignee')?.disabled).toBe(true);
		read.next(TASK);
		read.complete();
		fixture.detectChanges();
		expect(select('task-assignee')?.disabled).toBe(false);
	});

	it('keeps the controls held after a change it could not read again, and offers to read again', () => {
		// The change went through; the read after it failed (a passing failure answers undefined).
		tasks.reload.mockReturnValueOnce(of(undefined));
		pick('task-assignee', ['e1', 'e2']);
		expect(updateTask).toHaveBeenCalledWith('m1', 't1', { assigneeEmployeeIds: ['e1', 'e2'] });
		// What the card holds may be older than what is stored: no change until a read succeeds.
		expect(select('task-assignee')?.disabled).toBe(true);
		expect(element().querySelector('[data-test="task-unsynced"]')?.textContent).toContain('CHAT.TASKS.READ_FAILED');
		(element().querySelector('[data-test="task-retry"]') as HTMLButtonElement).click();
		fixture.detectChanges();
		expect(tasks.reload).toHaveBeenCalledTimes(2);
		expect(select('task-assignee')?.disabled).toBe(false);
		expect(element().querySelector('[data-test="task-unsynced"]')).toBeNull();
	});

	it('clears the priority, and sends the assignees as picked', () => {
		pick('task-priority', '');
		expect(updateTask).toHaveBeenLastCalledWith('m1', 't1', { priority: null });
		pick('task-assignee', ['e1', 'e2']);
		expect(updateTask).toHaveBeenLastCalledWith('m1', 't1', { assigneeEmployeeIds: ['e1', 'e2'] });
		pick('task-assignee', []);
		expect(updateTask).toHaveBeenLastCalledWith('m1', 't1', { assigneeEmployeeIds: [] });
	});

	it('keeps the assignees the list does not offer (an inactive employee, one past its limit)', () => {
		fixture.componentRef.setInput('summary', { ...TASK, assigneeIds: ['e1', 'gone'] });
		fixture.detectChanges();
		// The select answers only the ids it has options for.
		pick('task-assignee', ['e1', 'e2']);
		expect(updateTask).toHaveBeenLastCalledWith('m1', 't1', { assigneeEmployeeIds: ['e1', 'e2', 'gone'] });
	});

	it('turns overdue when its due moment passes while the card is open', () => {
		jest.useFakeTimers({ now: new Date('2026-12-04T10:00:00.000Z') });
		try {
			fixture.componentRef.setInput('summary', { ...TASK, dueDate: '2026-12-04T11:00:00.000Z' });
			fixture.detectChanges();
			const due = () => element().querySelector('[data-test="task-due"]')?.classList;
			expect(due()).not.toContain('overdue');
			jest.advanceTimersByTime(60 * 60 * 1000 + 10);
			fixture.detectChanges();
			expect(due()).toContain('overdue');
		} finally {
			jest.useRealTimers();
		}
	});

	it('shows no finished task as overdue, though nothing set its resolved date', () => {
		fixture.componentRef.setInput('summary', { ...TASK, dueDate: '2020-01-15T00:00:00.000Z', finished: true });
		fixture.detectChanges();
		expect(element().querySelector('[data-test="task-due"]')?.classList).not.toContain('overdue');
	});

	it('sends nothing when the pick changes nothing, or while a change is on its way', () => {
		pick('task-status', 'Open');
		pick('task-priority', 'high');
		pick('task-assignee', ['e1']);
		expect(updateTask).not.toHaveBeenCalled();
		updateTask.mockReturnValueOnce(new Subject<IChatTaskUpdateResult>());
		pick('task-status', 'Done');
		pick('task-priority', 'low');
		expect(updateTask).toHaveBeenCalledTimes(1);
	});

	it("shows the platform's refusal and reads the task again", () => {
		updateTask.mockReturnValueOnce(throwError(() => ({ status: 403, error: { message: 'Changing a task needs ORG_TASK_EDIT.' } })));
		pick('task-status', 'Done');
		expect(element().querySelector('[data-test="task-error"]')?.textContent).toContain('Changing a task needs ORG_TASK_EDIT.');
		expect(tasks.reload).toHaveBeenCalledWith('t1');
	});

	it('keeps the controls still while a change is saved', () => {
		const answer = new Subject<IChatTaskUpdateResult>();
		updateTask.mockReturnValueOnce(answer);
		pick('task-status', 'Done');
		expect(select('task-status')?.disabled).toBe(true);
		answer.next({ task: { id: 't1' }, events: [] } as unknown as IChatTaskUpdateResult);
		answer.complete();
		fixture.detectChanges();
		expect(select('task-status')?.disabled).toBe(false);
	});

	it('shows the status only, to a reader who may not change tasks or where the message cannot be written to', () => {
		granted.clear();
		fixture.componentRef.setInput('summary', { ...TASK });
		fixture.detectChanges();
		expect(select('task-status')).toBeNull();
		expect(element().querySelector('.task-status')?.textContent).toContain('Open');

		granted.add(PermissionsEnum.ALL_ORG_EDIT);
		fixture.componentRef.setInput('editable', false);
		fixture.componentRef.setInput('summary', { ...TASK });
		fixture.detectChanges();
		expect(select('task-status')).toBeNull();
	});

	it('names a task the reader may not see by its id, with nothing to change', () => {
		fixture.componentRef.setInput('summary', null);
		fixture.detectChanges();
		expect(element().textContent).toContain('CHAT.MESSAGE.TASK');
		expect(element().textContent).toContain('t1');
		expect(select('task-status')).toBeNull();
	});
});
