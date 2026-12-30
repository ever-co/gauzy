import * as net from 'node:net';
import { ISMTPConfig } from '@gauzy/common';
import { SMTPUtils } from './utils';

const config = {
	host: 'mail.example.com',
	port: 587,
	secure: false,
	auth: { user: 'user', pass: 'pass' },
	fromAddress: 'noreply@example.com'
} as ISMTPConfig;

describe('SMTPUtils: how long a mail server may take', () => {
	const env = { ...process.env };

	afterEach(() => {
		process.env = { ...env };
	});

	it('gives a slow server time, and less than the mail library does', () => {
		expect(SMTPUtils.buildTransportFromSMTPConfig(config)).toMatchObject({
			connectionTimeout: 60_000,
			greetingTimeout: 30_000,
			socketTimeout: 300_000
		});
	});

	it('takes other limits from the environment, and ignores what is not one', () => {
		process.env.MAIL_CONNECTION_TIMEOUT_MS = '120000';
		process.env.MAIL_GREETING_TIMEOUT_MS = 'soon';
		process.env.MAIL_SOCKET_TIMEOUT_MS = '0';
		expect(SMTPUtils.buildTransportFromSMTPConfig(config)).toMatchObject({
			connectionTimeout: 120_000,
			greetingTimeout: 30_000,
			socketTimeout: 300_000
		});
	});

	it('gives up on a server that takes the connection and says nothing', async () => {
		process.env.MAIL_GREETING_TIMEOUT_MS = '200';
		const sockets: net.Socket[] = [];
		const server = net.createServer((socket) => sockets.push(socket.on('error', () => undefined)));
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		try {
			const { port } = server.address() as net.AddressInfo;
			const isUsable = await SMTPUtils.verifyTransporter({
				host: '127.0.0.1',
				port,
				secure: false,
				username: 'user',
				password: 'pass',
				fromAddress: 'noreply@example.com'
			});
			expect(isUsable).toBe(false);
		} finally {
			for (const socket of sockets) socket.destroy();
			await new Promise((resolve) => server.close(resolve));
		}
	});
});
