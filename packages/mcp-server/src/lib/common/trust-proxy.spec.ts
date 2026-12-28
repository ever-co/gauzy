import express from 'express';
import { AddressInfo } from 'node:net';
import { trustProxySetting } from './trust-proxy';

/** The client's address an app with this setting sees for a request with these `X-Forwarded-For` entries. */
async function addressSeen(setting: number | string[] | undefined, forwardedFor: string): Promise<string> {
	const app = express();
	if (setting !== undefined) app.set('trust proxy', setting);
	app.get('/', (req, res) => {
		res.send(req.ip);
	});
	const server = app.listen(0, '127.0.0.1');
	await new Promise((resolve) => server.once('listening', resolve));
	try {
		const { port } = server.address() as AddressInfo;
		const response = await fetch(`http://127.0.0.1:${port}/`, { headers: { 'X-Forwarded-For': forwardedFor } });
		return await response.text();
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
}

const CLIENT = '203.0.113.7';
const OUTER_PROXY = '198.51.100.2';

describe('trustProxySetting', () => {
	it('sees the address the proxy added, whatever the client wrote before it', async () => {
		const setting = trustProxySetting([], true);
		expect(await addressSeen(setting, CLIENT)).toBe(CLIENT);
		expect(await addressSeen(setting, `192.0.2.1, ${CLIENT}`)).toBe(CLIENT);
		expect(await addressSeen(setting, `192.0.2.2, ${CLIENT}`)).toBe(CLIENT);
	});

	it('takes the number of proxies, so clients behind two of them are told apart', async () => {
		const forwardedFor = `192.0.2.1, ${CLIENT}, ${OUTER_PROXY}`;
		expect(await addressSeen(trustProxySetting(['2'], true), forwardedFor)).toBe(CLIENT);
		expect(await addressSeen(trustProxySetting([], true), forwardedFor)).toBe(OUTER_PROXY);
	});

	it('takes addresses and the named ranges as before', async () => {
		expect(trustProxySetting([' 10.0.0.1 ', ''], true)).toEqual(['10.0.0.1']);
		const setting = trustProxySetting(['loopback', OUTER_PROXY], true);
		expect(await addressSeen(setting, `${CLIENT}, ${OUTER_PROXY}`)).toBe(CLIENT);
	});

	it('trusts none outside production unless told to', () => {
		expect(trustProxySetting([], false)).toBeUndefined();
		expect(trustProxySetting(['1'], false)).toBe(1);
	});
});
