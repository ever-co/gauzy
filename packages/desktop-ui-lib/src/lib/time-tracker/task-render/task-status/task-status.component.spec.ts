import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ITaskStatus } from '@gauzy/contracts';
import { NbOverlayContainerAdapter } from '@nebular/theme';
import { BehaviorSubject } from 'rxjs';
import { Store } from '../../../services';
import { ColorAdapter } from '../../../utils';
import { ITaskRender } from '../task-render.component';
import { TaskStatusComponent } from './task-status.component';

describe('TaskStatusComponent, with the keyboard', () => {
	const status = (name: string) => ({ id: name, name, color: '#000000' }) as ITaskStatus;
	let fixture: ComponentFixture<TaskStatusComponent>;
	let row: HTMLElement;
	let updated: jest.Mock;

	beforeEach(async () => {
		// The color library is an ES module, which these tests do not load
		jest.spyOn(ColorAdapter, 'background').mockReturnValue('#ffffff');
		jest.spyOn(ColorAdapter, 'contrast').mockReturnValue('#000000');
		await TestBed.configureTestingModule({
			imports: [TaskStatusComponent],
			providers: [
				{
					provide: Store,
					useValue: { statuses$: new BehaviorSubject(['open', 'in-progress', 'done'].map(status)) }
				}
			]
		}).compileComponents();
		TestBed.inject(NbOverlayContainerAdapter).setContainer(document.body); // as <nb-layout> does
		fixture = TestBed.createComponent(TaskStatusComponent);
		fixture.componentInstance.rowData = { id: 'task-1', taskStatus: status('open') } as ITaskRender;
		updated = jest.fn();
		fixture.componentInstance.updated.subscribe(updated);
		const table = document.body.appendChild(document.createElement('table'));
		row = table.insertRow();
		row.tabIndex = -1;
		row.appendChild(fixture.nativeElement);
		fixture.detectChanges();
	});

	afterEach(() => {
		fixture.destroy();
		row.closest('table').remove();
		jest.restoreAllMocks();
	});

	const control = (): HTMLElement => fixture.nativeElement.querySelector('[role="button"]');
	const items = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]'));

	/** What Enter on the control does (`TableKeyboardDirective`). */
	function open(): void {
		control().focus();
		control().dispatchEvent(new MouseEvent('click'));
		fixture.detectChanges();
	}

	function press(key: string): void {
		document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
		fixture.detectChanges();
	}

	it('opens its menu on the first status and moves through it', () => {
		open();
		expect(control().getAttribute('aria-expanded')).toBe('true');
		expect(items()).toHaveLength(3);
		expect(document.activeElement).toBe(items()[0]);

		press('ArrowDown');
		expect(document.activeElement).toBe(items()[1]);
		press('End');
		press('ArrowDown');
		expect(document.activeElement).toBe(items()[0]);
		press('ArrowUp');
		expect(document.activeElement).toBe(items()[2]);
	});

	it('changes the status with Enter and goes back to the row', () => {
		open();
		press('ArrowDown');
		press('Enter');

		expect(updated).toHaveBeenCalledTimes(1);
		expect(updated).toHaveBeenCalledWith(expect.objectContaining({ name: 'in-progress' }));
		expect(items()).toHaveLength(0);
		expect(document.activeElement).toBe(row);
	});

	it('closes with Escape, changes nothing and goes back to the control', () => {
		open();
		press('Escape');

		expect(updated).not.toHaveBeenCalled();
		expect(items()).toHaveLength(0);
		expect(document.activeElement).toBe(control());
		expect(control().getAttribute('aria-expanded')).toBe('false');
	});

	it('leaves a click of the mouse as it was: the menu is opened by being over the control', () => {
		control().dispatchEvent(new MouseEvent('click', { detail: 1 }));
		fixture.detectChanges();

		expect(items()).toHaveLength(0);
	});
});
