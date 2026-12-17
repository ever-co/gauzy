import { ISortConfig } from 'angular2-smart-table';
import { ServerDataSource } from '@gauzy/ui-core/core';

/**
 * [GARD] How the task list's columns sort on the server.
 *
 * The table sorts by the column's key, and the API's `order` takes an entity field. A column whose key is a relation
 * (`project`) needs a field of that relation (`order[project][name]`): `order[project]=ASC` makes the API answer
 * 400 "Property "0" was not found in "OrganizationProject"", and the table then sends that sort with every later
 * read, so each filter change fails too. A column whose key is no field at all (`taskNumber`) fails the same way.
 *
 * - a string: the field path the API sorts by, dot-separated for a relation's field;
 * - `null`: a column built in the browser, which the server cannot sort; it is left out of `order` (the column is
 *   declared `isSortable: false` as well, so this only covers a sort set before that).
 *
 * A column not listed sorts by its own key, which is a field of the task.
 */
export const TASK_LIST_SORT_FIELDS: Readonly<Record<string, string | null>> = {
	taskNumber: 'number',
	parent: 'parent.number',
	project: 'project.name',
	createdByUser: 'createdByUser.firstName',
	assignTo: null,
	employeesMergedTeams: null
};

/**
 * [GARD] The API's `order` for the table's sort: `{ project: { name: 'ASC' }, dueDate: 'DESC' }`, which the source
 * sends as `order[project][name]=ASC&order[dueDate]=DESC`. A sort without a direction is left out.
 */
export function toTaskListOrder(sortConf: ReadonlyArray<Pick<ISortConfig, 'field' | 'direction'>> = []) {
	const order: Record<string, unknown> = {};
	for (const { field, direction } of sortConf) {
		if (!direction) {
			continue;
		}
		const path = field in TASK_LIST_SORT_FIELDS ? TASK_LIST_SORT_FIELDS[field] : field;
		if (!path) {
			continue;
		}
		const keys = path.split('.');
		const last = keys.pop();
		let node = order;
		for (const key of keys) {
			const next = node[key];
			node = node[key] = next && typeof next === 'object' ? (next as Record<string, unknown>) : {};
		}
		node[last] = direction.toUpperCase();
	}
	return order;
}

/**
 * The task list's server source. The list's `finalize` reports a failed read once, so a read that the table or the
 * pager starts through the source (a refresh, another page) leaves no unhandled rejection behind and draws nothing.
 */
export class TaskListSource extends ServerDataSource {
	/** [GARD] Sorts by fields the API knows: see `TASK_LIST_SORT_FIELDS`. */
	protected override addSortRequestParams(): { [key: string]: any } {
		if (!this.sortConf) {
			return {};
		}
		return { [this.conf.sortDirKey]: toTaskListOrder(this.sortConf) };
	}

	protected override emitOnChanged(action: string): void {
		this.getElements().then(
			(elements) =>
				this.onChangedSource.next({
					action,
					elements,
					paging: this.getPaging(),
					filter: this.getFilter(),
					sort: this.getSort()
				}),
			() => undefined
		);
	}
}
