import { ClientSelectorService } from '../client-selector/+state/client-selector.service';
import { ClientSelectorStore } from '../client-selector/+state/client-selector.store';
import { NoteService } from '../note/+state/note.service';
import { ProjectSelectorService } from '../project-selector/+state/project-selector.service';
import { ProjectSelectorStore } from '../project-selector/+state/project-selector.store';
import { TaskSelectorService } from '../task-selector/+state/task-selector.service';
import { TaskSelectorStore } from '../task-selector/+state/task-selector.store';
import { TeamSelectorService } from '../team-selector/+state/team-selector.service';
import { TeamSelectorStore } from '../team-selector/+state/team-selector.store';
import { SelectorStore } from '../../+state/selector.store';
import { TimeTrackerFormService } from './time-tracker-form.service';

type Entry = { id: string; name: string };

/** A selector over its real store, as the form reads and writes it. */
function selectorOver(selectorStore: SelectorStore<any>) {
	return {
		selectorStore,
		get selected(): Entry {
			return selectorStore.getValue().selected;
		},
		set selected(selected: Entry | string) {
			selectorStore.updateSelected(selected);
		},
		get selectedId(): string {
			return selectorStore.getValue().selected?.id;
		},
		get data(): Entry[] {
			return selectorStore.getValue().data;
		}
	};
}

describe('TimeTrackerFormService', () => {
	const entry = (id: string): Entry => ({ id, name: `Name of ${id}` });
	let clients: ReturnType<typeof selectorOver>;
	let projects: ReturnType<typeof selectorOver>;
	let teams: ReturnType<typeof selectorOver>;
	let tasks: ReturnType<typeof selectorOver>;
	let note: { note: string };
	let form: TimeTrackerFormService;

	beforeEach(() => {
		clients = selectorOver(new ClientSelectorStore());
		projects = selectorOver(new ProjectSelectorStore());
		teams = selectorOver(new TeamSelectorStore());
		tasks = selectorOver(new TaskSelectorStore());
		note = { note: 'Writing the report' };
		form = new TimeTrackerFormService(
			clients as unknown as ClientSelectorService,
			projects as unknown as ProjectSelectorService,
			teams as unknown as TeamSelectorService,
			tasks as unknown as TaskSelectorService,
			note as unknown as NoteService
		);
		projects.selectorStore.updateData([entry('project-1'), entry('project-2')]);
		projects.selected = 'project-1';
		tasks.selectorStore.updateData([entry('task-1'), entry('task-2')]);
		tasks.selected = 'task-1';
	});

	/** The change dialog: another project chosen, whose tasks replace the list, and one of them. */
	const chooseAnotherProject = () => {
		projects.selected = 'project-2';
		tasks.selectorStore.update({ page: 1, data: [entry('task-3')] });
		tasks.selected = 'task-3';
		note.note = 'Another note';
	};

	it('loses the task when the ids are set again after a change of project emptied its list', () => {
		const before = form.getState();
		chooseAnotherProject();

		form.setState(before);

		expect(tasks.selected).toBeUndefined();
	});

	it('gives back each selection as the object it was, put back in its list, after a change of project', () => {
		const before = form.getSelection();
		chooseAnotherProject();

		form.restoreSelection(before);

		expect(projects.selected).toEqual(entry('project-1'));
		expect(tasks.selected).toEqual(entry('task-1'));
		expect(tasks.data).toContainEqual(entry('task-1'));
		expect(note.note).toBe('Writing the report');
		expect(form.getState()).toMatchObject({ projectId: 'project-1', taskId: 'task-1' });
	});

	it('gives back no selection where there was none', () => {
		const before = form.getSelection();
		teams.selectorStore.updateData([entry('team-1')]);
		teams.selected = 'team-1';

		form.restoreSelection(before);

		expect(teams.selected).toBeNull();
		expect(clients.selected).toBeNull();
	});
});
