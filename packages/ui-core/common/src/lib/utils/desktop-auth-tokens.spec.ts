import { DesktopAuthTokenChannel } from '@gauzy/contracts';
import { IDesktopTokenIpc, newerDesktopTokens, refreshTokensThroughDesktop } from './desktop-auth-tokens';

/**
 * The Gauzy window and the timer window of the desktop app hold the same refresh token, which the API replaces at each
 * refresh: a window refreshes in its turn only, and takes over the pair another window got instead of presenting the
 * refresh token that pair replaced.
 */
describe('desktop auth tokens', () => {
	const newer = { token: 'access-2', refreshToken: 'refresh-2' };

	/** An `ipcRenderer` whose main process answers each channel with what `answers` gives. */
	const ipcAnswering = (answers: Partial<Record<DesktopAuthTokenChannel, (payload: any) => unknown>>) => {
		const ipc = {
			invoke: jest.fn(async (channel: DesktopAuthTokenChannel, payload: unknown) => {
				const answer = answers[channel];
				if (!answer) {
					throw new Error(`No handler registered for '${channel}'`);
				}
				return answer(payload);
			})
		};
		return ipc as IDesktopTokenIpc & { invoke: jest.Mock };
	};

	describe('refreshTokensThroughDesktop', () => {
		it('refreshes as before when the main process does not take part', async () => {
			const ipc = ipcAnswering({});
			const refresh = jest.fn(async () => ({ token: 'access-1', refresh_token: 'refresh-1' }));

			await expect(refreshTokensThroughDesktop(ipc, 'refresh-0', refresh)).resolves.toEqual({
				token: 'access-1',
				refresh_token: 'refresh-1'
			});
			expect(refresh).toHaveBeenCalledWith('refresh-0');
			expect(ipc.invoke).toHaveBeenCalledTimes(1);
		});

		it('refreshes as before when the main process answers something else', async () => {
			const ipc = ipcAnswering({ [DesktopAuthTokenChannel.BEFORE_REFRESH]: () => null });
			const refresh = jest.fn(async () => ({ token: 'access-1', refresh_token: 'refresh-1' }));

			await refreshTokensThroughDesktop(ipc, 'refresh-0', refresh);

			expect(refresh).toHaveBeenCalledWith('refresh-0');
		});

		it('takes over the pair another window refreshed to, without refreshing', async () => {
			const ipc = ipcAnswering({
				[DesktopAuthTokenChannel.BEFORE_REFRESH]: () => ({ tokens: newer, refresh: false })
			});
			const refresh = jest.fn();

			await expect(refreshTokensThroughDesktop(ipc, 'refresh-0', refresh)).resolves.toEqual({
				token: 'access-2',
				refresh_token: 'refresh-2'
			});
			expect(refresh).not.toHaveBeenCalled();
			expect(ipc.invoke).toHaveBeenCalledWith(DesktopAuthTokenChannel.BEFORE_REFRESH, { refreshToken: 'refresh-0' });
		});

		it('refreshes in its turn and tells the main process the pair it got', async () => {
			const ipc = ipcAnswering({
				[DesktopAuthTokenChannel.BEFORE_REFRESH]: () => ({ tokens: null, refresh: true }),
				[DesktopAuthTokenChannel.AFTER_REFRESH]: () => undefined
			});
			const refresh = jest.fn(async () => ({ token: 'access-1', refresh_token: 'refresh-1' }));

			await expect(refreshTokensThroughDesktop(ipc, 'refresh-0', refresh)).resolves.toEqual({
				token: 'access-1',
				refresh_token: 'refresh-1'
			});
			expect(refresh).toHaveBeenCalledWith('refresh-0');
			expect(ipc.invoke).toHaveBeenLastCalledWith(DesktopAuthTokenChannel.AFTER_REFRESH, {
				token: 'access-1',
				refreshToken: 'refresh-1'
			});
		});

		it('names its turn when it reports, so a report ends that turn only and not a later one of the window', async () => {
			const ipc = ipcAnswering({
				[DesktopAuthTokenChannel.BEFORE_REFRESH]: () => ({ tokens: null, refresh: true, turn: 7 }),
				[DesktopAuthTokenChannel.AFTER_REFRESH]: () => undefined
			});

			await refreshTokensThroughDesktop(ipc, 'refresh-0', async () => ({ token: 'access-1', refresh_token: 'refresh-1' }));
			await expect(
				refreshTokensThroughDesktop(ipc, 'refresh-1', async () => {
					throw new Error('401');
				})
			).rejects.toThrow('401');

			expect(ipc.invoke.mock.calls.filter(([channel]) => channel === DesktopAuthTokenChannel.AFTER_REFRESH)).toEqual([
				[DesktopAuthTokenChannel.AFTER_REFRESH, { turn: 7, token: 'access-1', refreshToken: 'refresh-1' }],
				[DesktopAuthTokenChannel.AFTER_REFRESH, { turn: 7 }]
			]);
		});

		it('refreshes with the newer refresh token the main process keeps when its access token is about to expire', async () => {
			const ipc = ipcAnswering({
				[DesktopAuthTokenChannel.BEFORE_REFRESH]: () => ({ tokens: newer, refresh: true }),
				[DesktopAuthTokenChannel.AFTER_REFRESH]: () => undefined
			});
			const refresh = jest.fn(async () => ({ token: 'access-3', refresh_token: 'refresh-3' }));

			await refreshTokensThroughDesktop(ipc, 'refresh-0', refresh);

			expect(refresh).toHaveBeenCalledWith('refresh-2');
		});

		it('asks the main process before giving up on a refused refresh, and takes over the newer pair', async () => {
			const refused = new Error('401 Token is rotated');
			const ipc = ipcAnswering({
				[DesktopAuthTokenChannel.BEFORE_REFRESH]: (request) =>
					request.onlyIfNewer ? { tokens: newer, refresh: false } : { tokens: null, refresh: true },
				[DesktopAuthTokenChannel.AFTER_REFRESH]: () => undefined
			});
			const refresh = jest.fn(async () => {
				throw refused;
			});

			await expect(refreshTokensThroughDesktop(ipc, 'refresh-0', refresh)).resolves.toEqual({
				token: 'access-2',
				refresh_token: 'refresh-2'
			});
			expect(refresh).toHaveBeenCalledTimes(1);
			expect(ipc.invoke.mock.calls).toEqual([
				[DesktopAuthTokenChannel.BEFORE_REFRESH, { refreshToken: 'refresh-0' }],
				[DesktopAuthTokenChannel.AFTER_REFRESH, {}],
				[DesktopAuthTokenChannel.BEFORE_REFRESH, { refreshToken: 'refresh-0', onlyIfNewer: true }]
			]);
		});

		it('fails as before when the main process has no newer pair either', async () => {
			const refused = new Error('401 Token is not active');
			const ipc = ipcAnswering({
				[DesktopAuthTokenChannel.BEFORE_REFRESH]: (request) =>
					request.onlyIfNewer ? { tokens: null, refresh: false } : { tokens: null, refresh: true },
				[DesktopAuthTokenChannel.AFTER_REFRESH]: () => undefined
			});
			const refresh = jest.fn(async () => {
				throw refused;
			});

			await expect(refreshTokensThroughDesktop(ipc, 'refresh-0', refresh)).rejects.toBe(refused);
			expect(refresh).toHaveBeenCalledTimes(1);
		});

		it('retries once only, with the newer refresh token, then fails with the first error', async () => {
			const refused = new Error('401');
			const ipc = ipcAnswering({
				[DesktopAuthTokenChannel.BEFORE_REFRESH]: (request) =>
					request.onlyIfNewer ? { tokens: newer, refresh: true } : { tokens: null, refresh: true },
				[DesktopAuthTokenChannel.AFTER_REFRESH]: () => undefined
			});
			const refresh = jest.fn(async () => {
				throw refused;
			});

			await expect(refreshTokensThroughDesktop(ipc, 'refresh-0', refresh)).rejects.toBe(refused);
			expect(refresh.mock.calls).toEqual([['refresh-0'], ['refresh-2']]);
		});

		it('ends its turn when the main process cannot be told the result', async () => {
			const ipc = ipcAnswering({
				[DesktopAuthTokenChannel.BEFORE_REFRESH]: () => ({ tokens: null, refresh: true })
			});
			const refresh = jest.fn(async () => ({ token: 'access-1', refresh_token: 'refresh-1' }));

			await expect(refreshTokensThroughDesktop(ipc, 'refresh-0', refresh)).resolves.toEqual({
				token: 'access-1',
				refresh_token: 'refresh-1'
			});
		});
	});

	describe('newerDesktopTokens', () => {
		it('answers the newer pair the main process keeps', async () => {
			const ipc = ipcAnswering({ [DesktopAuthTokenChannel.NEWER]: () => newer });

			await expect(newerDesktopTokens(ipc, 'refresh-0')).resolves.toEqual(newer);
			expect(ipc.invoke).toHaveBeenCalledWith(DesktopAuthTokenChannel.NEWER, { refreshToken: 'refresh-0' });
		});

		it.each([
			['the main process has none', () => null],
			['the main process answers something else', () => ({ token: 'access-2' })],
			['the main process does not take part', undefined]
		])('answers null when %s', async (_, answer) => {
			const ipc = ipcAnswering(answer ? { [DesktopAuthTokenChannel.NEWER]: answer } : {});

			await expect(newerDesktopTokens(ipc, 'refresh-0')).resolves.toBeNull();
		});

		it('does not ask without a refresh token', async () => {
			const ipc = ipcAnswering({ [DesktopAuthTokenChannel.NEWER]: () => newer });

			await expect(newerDesktopTokens(ipc, null)).resolves.toBeNull();
			expect(ipc.invoke).not.toHaveBeenCalled();
		});
	});
});
