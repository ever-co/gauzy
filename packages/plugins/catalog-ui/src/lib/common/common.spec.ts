import { HttpErrorResponse } from '@angular/common/http';
import { defer, Observable, of, Subject } from 'rxjs';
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

	it('keeps what a change was answered over a read that began before it', () => {
		const read = new CatalogRead<string>();
		const slow = new Subject<string>();
		read.start(slow);
		read.put('changed');
		slow.next('before the change');
		expect(read.answer()).toBe('changed');
		expect(read.loading()).toBe(false);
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

	it('is finished after its panel shows something else, without a word there or keeping the next one waiting', () => {
		const change = new CatalogChange();
		const done = jest.fn();
		const [refused, saved, next] = [new Subject<string>(), new Subject<string>(), new Subject<string>()];
		change.run(refused, done);
		change.startOver();
		change.run(saved, done);
		refused.error(failure(400, 'Not this one.'));
		expect([change.saving(), change.refused(), change.detail()]).toEqual([true, false, null]);
		change.startOver();
		change.run(next, done);
		saved.next('saved');
		expect(done.mock.calls).toEqual([['saved']]);
		expect(change.saving()).toBe(true);
		next.error(failure(400, 'This one.'));
		expect([change.saving(), change.detail()]).toEqual([false, 'This one.']);
	});

	it('is sent once the one before it has ended, also when that one was about something else', () => {
		const change = new CatalogChange();
		const sent: string[] = [];
		const request = (name: string, answer: Observable<string>) =>
			defer(() => {
				sent.push(name);
				return answer;
			});
		const [first, second] = [new Subject<string>(), new Subject<string>()];
		change.run(request('first', first), jest.fn());
		change.startOver();
		change.run(request('second', second), jest.fn());
		expect(sent).toEqual(['first']);
		first.next('saved');
		expect(sent).toEqual(['first', 'second']);
		change.startOver();
		change.run(request('third', of('saved')), jest.fn());
		expect([sent.length, change.saving()]).toEqual([2, true]);
		second.error(failure(500));
		expect(sent).toEqual(['first', 'second', 'third']);
		expect([change.saving(), change.refused()]).toEqual([false, false]);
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
