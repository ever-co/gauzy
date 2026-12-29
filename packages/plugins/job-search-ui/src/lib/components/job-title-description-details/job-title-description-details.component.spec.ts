import { JobTitleDescriptionDetailsComponent } from './job-title-description-details.component';

describe('JobTitleDescriptionDetailsComponent link of a job post', () => {
	let open: jest.SpyInstance;

	beforeEach(() => {
		open = jest.spyOn(window, 'open').mockImplementation(() => null);
	});

	afterEach(() => open.mockRestore());

	/** Opens the job of a row, which only needs the row itself. */
	function openJob(rowData: any): void {
		const component = Object.create(JobTitleDescriptionDetailsComponent.prototype);
		component.rowData = rowData;
		component.openJob();
	}

	it('opens the post on the site it was found on', () => {
		openJob({ jobPost: { url: 'https://jobs.test/posts/1' } });

		expect(open).toHaveBeenCalledWith('https://jobs.test/posts/1', '_blank');
	});

	it('opens nothing for a row without a post', () => {
		openJob({});
		openJob(undefined);

		expect(open).not.toHaveBeenCalled();
	});

	it('opens no script or file given as the link', () => {
		openJob({ jobPost: { url: 'javascript:document.title' } });
		openJob({ jobPost: { url: 'file:///etc/hosts' } });

		expect(open).not.toHaveBeenCalled();
	});
});
