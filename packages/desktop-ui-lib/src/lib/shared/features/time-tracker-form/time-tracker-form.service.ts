import { Injectable } from '@angular/core';
import { SelectorService } from '../../+state/selector.service';
import { ClientSelectorService } from '../client-selector/+state/client-selector.service';
import { NoteService } from '../note/+state/note.service';
import { ProjectSelectorService } from '../project-selector/+state/project-selector.service';
import { TaskSelectorService } from '../task-selector/+state/task-selector.service';
import { TeamSelectorService } from '../team-selector/+state/team-selector.service';

export interface ITimeTrackerFormState {
	clientId: string;
	projectId: string;
	teamId: string;
	taskId: string;
	note: string;
}

/** What the form shows, as the selected objects themselves (null where nothing is selected). */
export interface ITimeTrackerFormSelection {
	client: unknown;
	project: unknown;
	team: unknown;
	task: unknown;
	note: string;
}

@Injectable({
	providedIn: 'root'
})
export class TimeTrackerFormService {
	constructor(
		private readonly clientSelectorService: ClientSelectorService,
		private readonly projectSelectorService: ProjectSelectorService,
		private readonly teamSelectorService: TeamSelectorService,
		private readonly taskSelectorService: TaskSelectorService,
		private readonly noteService: NoteService
	) {}

	// Get the current state from all selector services
	public getState(): ITimeTrackerFormState {
		return {
			clientId: this.clientSelectorService.selectedId ?? '',
			projectId: this.projectSelectorService.selectedId ?? '',
			teamId: this.teamSelectorService.selectedId ?? '',
			taskId: this.taskSelectorService.selectedId ?? '',
			note: this.noteService.note ?? ''
		};
	}

	public setState(state: Partial<ITimeTrackerFormState>): void {
		this.updateState(this.noteService, 'note', state.note);
		this.updateState(this.taskSelectorService, 'selected', state.taskId);
		this.updateState(this.projectSelectorService, 'selected', state.projectId);
		this.updateState(this.teamSelectorService, 'selected', state.teamId);
		this.updateState(this.clientSelectorService, 'selected', state.clientId);
	}

	/** What the form shows now, as the selected objects themselves, to show again with `restoreSelection`. */
	public getSelection(): ITimeTrackerFormSelection {
		return {
			client: this.clientSelectorService.selected ?? null,
			project: this.projectSelectorService.selected ?? null,
			team: this.teamSelectorService.selected ?? null,
			task: this.taskSelectorService.selected ?? null,
			note: this.noteService.note ?? ''
		};
	}

	/**
	 * Shows a selection read with `getSelection` again. Each one comes back as the object it was, put back in its list:
	 * looked up by id (`setState`) it could be lost, since a change of project, for one, empties the task list. The
	 * client and the project go back before the team and the task, whose lists their changes empty.
	 */
	public restoreSelection(selection: ITimeTrackerFormSelection): void {
		this.updateState(this.noteService, 'note', selection.note);
		this.restoreSelected(this.clientSelectorService, selection.client);
		this.restoreSelected(this.projectSelectorService, selection.project);
		this.restoreSelected(this.teamSelectorService, selection.team);
		this.restoreSelected(this.taskSelectorService, selection.task);
	}

	private restoreSelected<T>(service: SelectorService<T>, selected: unknown): void {
		if (selected) {
			service.selectorStore.appendData(selected as T);
		} else {
			service.selected = null;
		}
	}

	private updateState(service: any, key: string, newValue: any): void {
		if (newValue !== undefined && service[key] !== newValue) {
			service[key] = newValue;
		}
	}
}
