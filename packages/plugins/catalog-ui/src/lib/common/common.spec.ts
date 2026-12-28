import { HttpErrorResponse } from '@angular/common/http';
import { Subject } from 'rxjs';
import { CatalogChange, CatalogRead } from './catalog-request';
import { SharedRead } from './shared-read';

const failure = (status: number, message?: unknown) => new HttpErrorResponse({ status, error: { message } });

describe('CatalogRead', () => {
	it('never lets a late answer land over a newer one', () => {
		const read = new CatalogRead<string>();
		const slow = new Subject<string>();
		const quick = new Subject<string>();
		read.start(slow);
		read.start(quick);
		quick.next('new');
		slow.next('old');
		expect(read.answer()).toBe('new');
	});

	it.each([
		[500, 'failed', 'before'],
		[0, 'failed', 'before'],
		[403, 'permission', null],
		[404, 'missing', null]
	])('after a %i says "%s" and shows %j', (status, refusal, shown) => {
		const read = new CatalogRead<string>();
		const first = new Subject<string>();
		read.start(first);
		first.next('before');
		const second = new Subject<string>();
		read.start(second);
		expect(read.answer()).toBe('before');
		second.error(failure(status));
		expect(read.refusal()).toBe(refusal);
		expect(read.answer()).toBe(shown);
		expect(read.loading()).toBe(false);
	});
});

describe('CatalogChange', () => {
	it('makes one change at a time and forgets the last refusal with the next', () => {
		const change = new CatalogChange();
		const done = jest.fn();
		const first = new Subject<string>();
		change.run(first, done);
		change.run(new Subject<string>(), done);
		first.error(failure(400, 'The link is taken.'));
		expect(change.refused()).toBe(true);
		expect(change.detail()).toBe('The link is taken.');
		const second = new Subject<string>();
		change.run(second, done);
		expect(change.refused()).toBe(false);
		second.next('saved');
		expect(done.mock.calls).toEqual([['saved']]);
	});

	it('is finished after its page was left, and leads nowhere then', () => {
		const change = new CatalogChange();
		const done = jest.fn();
		const request = new Subject<string>();
		change.run(request, done);
		change.leave();
		expect(request.observed).toBe(true);
		request.next('saved');
		expect(change.saving()).toBe(false);
		expect(done).not.toHaveBeenCalled();
	});
});

describe('SharedRead', () => {
	it('asks once for everybody, again for another key, after a failure and when told to', () => {
		const shared = new SharedRead<string>();
		const requests: Subject<string>[] = [];
		const ask = (key: string) => {
			const answers: string[] = [];
			shared
				.get(key, () => {
					requests.push(new Subject<string>());
					return requests[requests.length - 1];
				})
				.subscribe({ next: (answer) => answers.push(answer), error: () => answers.push('failed') });
			return answers;
		};
		const first = ask('org-1');
		const second = ask('org-1');
		expect(requests).toHaveLength(1);
		requests[0].error(failure(500));
		expect([first, second]).toEqual([['failed'], ['failed']]);

		ask('org-1');
		expect(requests).toHaveLength(2);
		requests[1].next('items');
		requests[1].complete();
		expect(ask('org-1')).toEqual(['items']);
		expect(requests).toHaveLength(2);

		ask('org-2');
		expect(requests).toHaveLength(3);
		shared.forget();
		ask('org-2');
		expect(requests).toHaveLength(4);
	});
});
