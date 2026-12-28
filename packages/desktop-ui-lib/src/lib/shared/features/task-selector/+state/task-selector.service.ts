import { Injectable } from '@angular/core';
import { ITask, ITasksStatistics, TaskStatusEnum } from '@gauzy/contracts';
import { TranslateService } from '@ngx-translate/core';
import * as moment from 'moment';
import { IListReadOptions, TimeTrackerService } from '../../../../time-tracker/time-tracker.service';
import {
	ISelectorEntries,
	ISelectorLoadOptions,
	ISelectorPage,
	RefreshingSelectorService
} from '../../../+state/refreshing-selector.service';
import { Store, ToastrNotificationService } from '../../../../services';
import { ProjectSelectorQuery } from '../../project-selector/+state/project-selector.query';
import { TeamSelectorQuery } from '../../team-selector/+state/team-selector.query';
import { TaskSelectorQuery } from './task-selector.query';
import { TaskSelectorStore } from './task-selector.store';

@Injectable({
	providedIn: 'root'
})
export class TaskSelectorService extends RefreshingSelectorService<ITask> {
	constructor(
		public readonly taskSelectorStore: TaskSelectorStore,
		public readonly taskSelectorQuery: TaskSelectorQuery,
		private readonly projectSelectorQuery: ProjectSelectorQuery,
		private readonly teamSelectorQuery: TeamSelectorQuery,
		private readonly timeTrackerService: TimeTrackerService,
		private readonly toastrNotifier: ToastrNotificationService,
		private readonly translateService: TranslateService,
		public readonly store: Store
	) {
		super(taskSelectorStore, taskSelectorQuery);
	}

	public get selectedId(): ITask['id'] {
		return this.taskSelectorQuery.selectedId;
	}

	public async addNewTask(title: ITask['title']): Promise<void> {
		if (!title) {
			return;
		}
		this.taskSelectorStore.setLoading(true);
		const { tenantId, organizationId, user, statuses } = this.store;
		const taskStatus = statuses.find((status) => status.isInProgress);
		const data = {
			tenantId,
			organizationId,
			projectId: this.projectSelectorQuery.selectedId
		};
		try {
			const member = { ...user.employee };
			const task: any = await this.timeTrackerService.saveNewTask(data, {
				title,
				organizationId,
				tenantId,
				taskStatus,
				status: TaskStatusEnum.IN_PROGRESS,
				dueDate: moment().add(1, 'day').utc().toDate(),
				estimate: 3600,
				...(member.id && { members: [member] }),
				...(this.projectSelectorQuery.selectedId && {
					projectId: this.projectSelectorQuery.selectedId
				})
			});
			this.taskSelectorStore.appendData(task);
			this.toastrNotifier.success(this.translateService.instant('TIMER_TRACKER.TOASTR.TASK_ADDED'));
			this.taskSelectorStore.setError(null);
		} catch (error) {
			console.error('ERROR', error);
			this.taskSelectorStore.setError(error);
		} finally {
			this.taskSelectorStore.setLoading(false);
		}
	}

	public async load(options?: { searchTerm?: string; projectId?: string }): Promise<void> {
		const isCurrent = this.requests.start(() => this.store.organizationId);
		try {
			this.taskSelectorStore.setLoading(true);
			if (this.store.isOffline) {
				this.taskSelectorStore.setLoading(false);
				console.warn('Offline mode: Unable to fetch tasks from the server.');
				return;
			}

			const { page: skip, limit: take } = this.taskSelectorQuery;
			const tasks = await this.read(this.startLoad(options), { skip, take }, isCurrent);
			if (!tasks) {
				return; // for a list emptied since, or another organization
			}
			if (tasks.data.length) {
				this.taskSelectorStore.updateInfiniteList(tasks);
			} else {
				this.taskSelectorStore.update({ data: [], total: 0 });
			}
			this.taskSelectorStore.setError(null);
		} catch (error) {
			if (!isCurrent()) {
				return;
			}
			this.toastrNotifier.error(error.message || 'An error occurred while fetching tasks.');
			this.taskSelectorStore.setError(error);
		} finally {
			this.taskSelectorStore.setLoading(false);
		}
	}

	protected get isOffline(): boolean {
		return this.store.isOffline;
	}

	protected requestFor(options: ISelectorLoadOptions) {
		const {
			organizationId,
			tenantId,
			user: {
				employee: { id: employeeId }
			}
		} = this.store;
		return {
			organizationId,
			tenantId,
			employeeId,
			searchTerm: options.searchTerm,
			projectId: this.projectSelectorQuery.selectedId,
			organizationTeamId: this.teamSelectorQuery.selectedId,
			...options
		};
	}

	/** Reads tasks with the time tracked on them. Page by page, tasks with time come first, as `merge` puts them. */
	protected async read(
		options: ISelectorLoadOptions,
		page: ISelectorPage,
		isCurrent: () => boolean,
		readOptions?: IListReadOptions
	): Promise<ISelectorEntries<ITask> | null> {
		const request = { ...this.requestFor(options), ...page };
		const { items: tasks, total } = await this.timeTrackerService.getPaginatedTasks(request, readOptions);
		if (!isCurrent()) {
			return null;
		}
		if (!tasks.length) {
			return { data: [], total: 0 };
		}
		const statistics = await this.timeTrackerService.getTasksStatistics(
			{ ...request, taskIds: tasks.map((task) => task.id) },
			readOptions
		);
		if (!isCurrent()) {
			return null;
		}
		const { limit } = this.taskSelectorQuery;
		const data: ITask[] = [];
		for (let first = 0; first < tasks.length; first += limit) {
			const ofPage = tasks.slice(first, first + limit);
			const ids = new Set(ofPage.map((task) => task.id));
			const ofPageStatistics = (statistics ?? []).filter((statistic) => ids.has(statistic?.id));
			data.push(...this.merge(ofPage, ofPageStatistics));
		}
		return { data, total };
	}

	public merge(tasks: ITask[], statistics: ITasksStatistics[]): (ITask & ITasksStatistics)[] {
		let arr: (ITask & ITasksStatistics)[] = [];
		arr = arr.concat(statistics, tasks);
		return arr.reduce((result, current) => {
			const existing = result.find((item: any) => item.id === current.id);
			if (existing) {
				const updatedAtMoment = moment(existing?.updatedAt, moment.ISO_8601).utc(true);
				const merged = {
					...existing,
					...current,
					...(updatedAtMoment.isAfter(current?.updatedAt)
						? {
							updatedAt: updatedAtMoment.toISOString()
						}
						: {})
				};
				// Replace the existing item in result
				const index = result.indexOf(existing);
				result[index] = merged;
			} else {
				result.push(current);
			}
			return result.filter((task) => !!task?.id);
		}, []);
	}
}
