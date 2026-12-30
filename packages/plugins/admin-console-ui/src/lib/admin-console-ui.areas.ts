import {
	ADMIN_DEAD_LETTERS_PATH,
	ADMIN_JOBS_PATH,
	ADMIN_QUEUES_PATH,
	ADMIN_WORKERS_PATH
} from './admin-console-ui.constants';

/** The areas of the console, in the order the home and the section menu name them. */
export type AdminAreaKey = 'jobs' | 'workers' | 'queues' | 'deadLetters';

export interface IAdminArea {
	key: AdminAreaKey;
	path: string;
	titleKey: string;
	descriptionKey: string;
	/** Whether it needs the permission to manage jobs, or the one to view them. */
	needsManage: boolean;
}

export const ADMIN_AREAS: readonly IAdminArea[] = [
	{
		key: 'jobs',
		path: ADMIN_JOBS_PATH,
		titleKey: 'ADMIN_CONSOLE.JOBS.TITLE',
		descriptionKey: 'ADMIN_CONSOLE.JOBS.HINT',
		needsManage: false
	},
	{
		key: 'workers',
		path: ADMIN_WORKERS_PATH,
		titleKey: 'ADMIN_CONSOLE.WORKERS.TITLE',
		descriptionKey: 'ADMIN_CONSOLE.WORKERS.HINT',
		needsManage: false
	},
	{
		key: 'queues',
		path: ADMIN_QUEUES_PATH,
		titleKey: 'ADMIN_CONSOLE.QUEUES.TITLE',
		descriptionKey: 'ADMIN_CONSOLE.QUEUES.HINT',
		needsManage: false
	},
	{
		key: 'deadLetters',
		path: ADMIN_DEAD_LETTERS_PATH,
		titleKey: 'ADMIN_CONSOLE.DEAD_LETTERS.TITLE',
		descriptionKey: 'ADMIN_CONSOLE.DEAD_LETTERS.HINT',
		needsManage: true
	}
];
