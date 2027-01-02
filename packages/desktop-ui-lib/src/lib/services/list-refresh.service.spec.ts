import { ListRefresh, ListRefreshService } from './list-refresh.service';

const SECOND = 1000;

describe('ListRefresh', () => {
	let isOffline: boolean;
	let read: jest.Mock<Promise<void>>;
	let list: ListRefresh;

	beforeEach(() => {
		jest.useFakeTimers();
		isOffline = false;
		read = jest.fn(async () => undefined);
		list = new ListRefresh(read, () => isOffline);
	});

	afterEach(() => jest.useRealTimers());

	/** The list opens, or the window gains focus, and what that starts is done. */
	async function open(): Promise<void> {
		list.request();
		await jest.advanceTimersByTimeAsync(0);
	}

	it('reads a list that opens', async () => {
		await open();

		expect(read).toHaveBeenCalledTimes(1);
	});

	it('reads once when the list opens twice within 30 seconds', async () => {
		await open();
		await jest.advanceTimersByTimeAsync(10 * SECOND);
		await open();
		await jest.advanceTimersByTimeAsync(19 * SECOND);

		expect(read).toHaveBeenCalledTimes(1);
	});

	it('reads once more as the 30 seconds end, for what was created since to show', async () => {
		await open();
		await jest.advanceTimersByTimeAsync(10 * SECOND);
		await open();
		await open();
		await jest.advanceTimersByTimeAsync(20 * SECOND);
		expect(read).toHaveBeenCalledTimes(2);

		await jest.advanceTimersByTimeAsync(120 * SECOND);
		expect(read).toHaveBeenCalledTimes(2);
	});

	it('counts a read made for another reason: its first page, a search', async () => {
		list.wasRead();
		await open();
		expect(read).not.toHaveBeenCalled();

		await jest.advanceTimersByTimeAsync(20 * SECOND);
		list.wasRead();
		await jest.advanceTimersByTimeAsync(10 * SECOND);
		expect(read).not.toHaveBeenCalled();

		await jest.advanceTimersByTimeAsync(20 * SECOND);
		expect(read).toHaveBeenCalledTimes(1);
	});

	it('does not read again for a list opened while it is being read', async () => {
		let answer: () => void;
		read.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
		await open();
		await jest.advanceTimersByTimeAsync(5 * SECOND);
		await open();
		answer();
		await jest.advanceTimersByTimeAsync(60 * SECOND);

		expect(read).toHaveBeenCalledTimes(1);
	});

	it('reads again 30 seconds after a read that failed', async () => {
		read.mockRejectedValueOnce(new Error('Request failed'));
		await open();
		await jest.advanceTimersByTimeAsync(30 * SECOND);
		await open();

		expect(read).toHaveBeenCalledTimes(2);
	});

	it('reads nothing offline, and at once when the list opens online again', async () => {
		isOffline = true;
		await open();
		await jest.advanceTimersByTimeAsync(60 * SECOND);
		expect(read).not.toHaveBeenCalled();

		isOffline = false;
		await open();
		expect(read).toHaveBeenCalledTimes(1);
	});

	it('drops a read still due when the connection is lost, or the list goes away', async () => {
		await open();
		await open();
		isOffline = true;
		await jest.advanceTimersByTimeAsync(30 * SECOND);
		isOffline = false;
		expect(read).toHaveBeenCalledTimes(1);

		await open();
		await open();
		list.cancel();
		await jest.advanceTimersByTimeAsync(60 * SECOND);
		expect(read).toHaveBeenCalledTimes(2);
	});

	it('reads when the clock was set back', async () => {
		await open();
		jest.setSystemTime(Date.now() - 3600 * SECOND);
		await open();

		expect(read).toHaveBeenCalledTimes(2);
	});
});

describe('ListRefreshService', () => {
	it('tells when the window gains focus, and not when a field in it does', () => {
		const focused = jest.fn();
		const subscription = new ListRefreshService().focused$.subscribe(focused);
		const field = document.body.appendChild(document.createElement('input'));

		field.dispatchEvent(new FocusEvent('focus'));
		expect(focused).not.toHaveBeenCalled();

		window.dispatchEvent(new FocusEvent('focus'));
		expect(focused).toHaveBeenCalledTimes(1);

		subscription.unsubscribe();
		window.dispatchEvent(new FocusEvent('focus'));
		expect(focused).toHaveBeenCalledTimes(1);
		field.remove();
	});
});
