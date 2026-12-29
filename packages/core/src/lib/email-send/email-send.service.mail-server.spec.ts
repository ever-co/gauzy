import * as dns from 'node:dns';
import * as net from 'node:net';
import { NotFoundException } from '@nestjs/common';
import * as policy from '../webhook/webhook-endpoint-policy';
import { EmailSendService } from './email-send.service';

/** A mail server that takes every mail; `mails` are the bodies it got. */
async function mailServer() {
	const mails: string[] = [];
	let connections = 0;
	const server = net.createServer((socket) => {
		connections++;
		let buffer = '';
		let body: string[] | undefined;
		const answers: Record<string, string> = {
			EHLO: '250-fake.test\r\n250 AUTH PLAIN',
			AUTH: '235 OK',
			DATA: '354 go ahead',
			QUIT: '221 bye'
		};
		const onLine = (line: string) => {
			if (body && line !== '.') {
				body.push(line);
				return;
			}
			if (body) {
				mails.push(body.join('\n'));
				body = undefined;
				socket.write('250 queued\r\n');
				return;
			}
			const command = line.slice(0, 4).toUpperCase();
			socket.write(`${answers[command] ?? '250 OK'}\r\n`);
			if (command === 'DATA') body = [];
		};
		socket.on('error', () => undefined);
		socket.on('data', (chunk) => {
			buffer += chunk.toString('utf8');
			const lines = buffer.split('\r\n');
			buffer = lines.pop() ?? '';
			lines.forEach(onLine);
		});
		socket.write('220 fake.test ESMTP\r\n');
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as net.AddressInfo;
	const close = () => new Promise((resolve) => server.close(resolve));
	return { mails, port, close, connections: () => connections };
}

describe("EmailSendService: a tenant's own mail server", () => {
	let server: Awaited<ReturnType<typeof mailServer>>;

	beforeEach(async () => {
		server = await mailServer();
		// A name of the tenant's, which leads to this machine.
		jest.spyOn(dns, 'lookup').mockImplementation(((_host: string, _options: unknown, callback: Function) =>
			callback(null, [{ address: '127.0.0.1', family: 4 }])) as never);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await server.close();
	});

	function serviceFor(level: 'organization' | 'tenant') {
		const row = {
			id: 'c1',
			host: 'mail.example.com',
			port: server.port,
			secure: false,
			fromAddress: 'team@example.com',
			username: 'user',
			password: 'pass',
			isPublicHostOnly: true
		};
		const findOneByOptions = jest.fn(async () => row);
		if (level === 'tenant') findOneByOptions.mockRejectedValueOnce(new NotFoundException());
		const render = { render: async () => 'Hello' };
		return new EmailSendService({ findOneByOptions } as never, render as never);
	}

	const scope = { organizationId: 'org', tenantId: 'tenant' };
	const mail = { message: { to: 'ada@example.com', subject: 'Hi', text: 'Hello Ada' } };

	it.each(['organization', 'tenant'] as const)('gets the mail of the %s at a public address', async (level) => {
		jest.spyOn(policy, 'isRefusedAddress').mockReturnValue(false);
		const email: any = await serviceFor(level).getEmailInstance(scope);
		await email.send(mail);
		expect(server.mails).toHaveLength(1);
		expect(server.mails[0]).toContain('Hello Ada');
	});

	it('is not connected to at a private address, to verify it or to send', async () => {
		await serviceFor('organization')
			.getEmailInstance(scope)
			.catch(() => undefined);
		expect(server.connections()).toBe(0);

		const isRefusedAddress = jest.spyOn(policy, 'isRefusedAddress').mockReturnValue(false);
		const email: any = await serviceFor('organization').getEmailInstance(scope);
		const verified = server.connections();
		expect(verified).toBe(1);
		// The name leads elsewhere by the time the mail goes.
		isRefusedAddress.mockReturnValue(true);
		await expect(email.send(mail)).rejects.toMatchObject({ code: 'EMAILSERVERREFUSED' });
		expect(server.connections()).toBe(verified);
		expect(server.mails).toHaveLength(0);
	});
});
