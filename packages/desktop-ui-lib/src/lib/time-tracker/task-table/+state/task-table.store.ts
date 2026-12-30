import { Injectable } from '@angular/core';
import { Store, StoreConfig } from '@datorama/akita';
import { ITask } from '@gauzy/contracts';

export interface ITaskTableState {
	data: ITask[];
	total: number;
	page: number;
	/**
	 * The row selected in the table, for its actions (the task's details). The table's own: selecting a row changes
	 * nothing of the timer's selection, which the table only follows.
	 */
	selected: ITask | null;
}

export function createInitialState(): ITaskTableState {
	return {
		data: [],
		page: 1,
		total: 0,
		selected: null
	};
}

@StoreConfig({ name: '_taskTable' })
@Injectable({ providedIn: 'root' })
export class TaskTableStore extends Store<ITaskTableState> {
	constructor() {
		super(createInitialState());
	}
}
