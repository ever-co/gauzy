import { JobSearchComponent } from './job-search.component';

describe('JobSearchComponent link of a job post', () => {
	let open: jest.SpyInstance;

	beforeEach(() => {
		open = jest.spyOn(window, 'open').mockImplementation(() => null);
	});

	afterEach(() => open.mockRestore());

	/** Views a selected job, which only needs the job itself. */
	function viewJob(url: string): void {
		const component = Object.create(JobSearchComponent.prototype);
		component.selectedJob = { jobPost: { url } };
		component.viewJob();
	}

	it('opens the post on the site it was found on', () => {
		viewJob('https://jobs.test/posts/1');

		expect(open).toHaveBeenCalledWith('https://jobs.test/posts/1', '_blank');
	});

	it('opens no script or file given as the link', () => {
		viewJob('javascript:document.title');
		viewJob('data:text/html,job');
		viewJob('file:///etc/hosts');

		expect(open).not.toHaveBeenCalled();
	});
});
