import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Observable } from 'rxjs';
import { DeadLetterStatus, JobExecutionStatus, JobTrigger } from '@gauzy/contracts';
import { AdminConsoleApiService } from './admin-console-api.service';

/** The requests the API's routes answer. */
describe('AdminConsoleApiService', () => {
	let api: AdminConsoleApiService;
	let http: HttpTestingController;

	beforeEach(() => {
		api = TestBed.inject(AdminConsoleApiService);
		http = TestBed.inject(HttpTestingController);
	});

	afterEach(() => http.verify());

	it.each([
		['jobs', () => api.jobs(), '/api/admin/jobs'],
		['one job, its id escaped', () => api.job('a/b c'), '/api/admin/jobs/a%2Fb%20c'],
		['the workers', () => api.workers(), '/api/admin/workers'],
		['the queues', () => api.queues(), '/api/admin/queues'],
		['one failed job', () => api.deadLetter('letter-1'), '/api/admin/dead-letters/letter-1']
	])('reads %s', (_name, read, url) => {
		(read() as Observable<unknown>).subscribe();
		expect(http.expectOne(url).request.method).toBe('GET');
	});

	it('asks for a page of runs with the filters that are set, and leaves the empty ones out', () => {
		api.jobRuns('mail', {
			status: JobExecutionStatus.FAILED,
			trigger: JobTrigger.MANUAL,
			startedAfter: new Date('2026-12-01T00:00:00.000Z'),
			startedBefore: null,
			limit: 50,
			offset: 0
		}).subscribe();
		const { request } = http.expectOne((one) => one.url === '/api/admin/jobs/mail/runs');
		expect(request.params.toString()).toBe(
			'status=FAILED&trigger=MANUAL&startedAfter=2026-12-01T00:00:00.000Z&limit=50&offset=0'
		);
	});

	it('changes the control of a job with the reason and the version it was read at', () => {
		api.changeJobControl('mail', { paused: true, reason: 'Provider down', version: 4 }).subscribe();
		const { request } = http.expectOne('/api/admin/jobs/mail/control');
		expect(request.method).toBe('PUT');
		expect(request.body).toEqual({ paused: true, reason: 'Provider down', version: 4 });
	});

	it('asks for a run', () => {
		api.runJob('mail').subscribe();
		expect(http.expectOne('/api/admin/jobs/mail/run').request.method).toBe('POST');
	});

	it('asks for a page of failed jobs', () => {
		api.deadLetters({
			status: DeadLetterStatus.NEW,
			queueName: '',
			jobName: 'send',
			limit: 50,
			offset: 50
		}).subscribe();
		const { request } = http.expectOne((one) => one.url === '/api/admin/dead-letters');
		expect(request.params.toString()).toBe('status=NEW&jobName=send&limit=50&offset=50');
	});

	it('replays by ids, and discards by ids with the reason', () => {
		api.replayDeadLetters(['a', 'b']).subscribe();
		const replay = http.expectOne('/api/admin/dead-letters/replay').request;
		expect([replay.method, replay.body]).toEqual(['POST', { ids: ['a', 'b'] }]);

		api.discardDeadLetters(['a'], 'Sent by hand').subscribe();
		const discard = http.expectOne('/api/admin/dead-letters/discard').request;
		expect([discard.method, discard.body]).toEqual(['POST', { ids: ['a'], reason: 'Sent by hand' }]);
	});
});
