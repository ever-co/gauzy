import * as dns from 'node:dns';
import * as dnsPromises from 'node:dns/promises';
import * as net from 'node:net';
import { environment } from '@gauzy/config';
import * as addresses from '../webhook/webhook-endpoint-policy';
import {
	ALLOW_PRIVATE_MAIL_SERVERS_ENV,
	mailSocketFor,
	MailSocketOpener,
	openPublicMailSocket,
	refusalForMailServer
} from './mail-server-policy';

const PUBLIC = '93.184.215.14';

/** What the check, then the connection, get for a name. */
function resolvesTo(checked: string, connected: string = checked) {
	jest.spyOn(dnsPromises, 'lookup').mockResolvedValue([{ address: checked, family: 4 }] as never);
	jest.spyOn(dns, 'lookup').mockImplementation(((_host: string, _options: unknown, callback: Function) => {
		callback(null, [{ address: connected, family: 4 }]);
	}) as never);
}

function open(host: string, port: number, opener = openPublicMailSocket): Promise<NodeJS.ErrnoException | null> {
	return new Promise((resolve) => {
		opener({ host, port, connectionTimeout: 2000 }, (error, options) => {
			options?.connection.destroy();
			resolve(error);
		});
	});
}

describe('the mail server of a tenant', () => {
	const env = { ...process.env };
	const ownHost = environment.smtpConfig.host;
	let server: net.Server;
	let port: number;
	let connections: number;

	beforeEach(async () => {
		connections = 0;
		server = net.createServer((socket) => {
			connections++;
			socket.on('error', () => undefined);
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		port = (server.address() as net.AddressInfo).port;
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		process.env = { ...env };
		environment.smtpConfig.host = ownHost;
		await new Promise((resolve) => server.close(resolve));
	});

	it.each([
		'127.0.0.1',
		'10.0.0.5',
		'169.254.169.254',
		'[::1]',
		'fe80::1%eth0',
		'::ffff:10.0.0.5',
		'localhost',
		'LOCALHOST.',
		'redis',
		'vault.internal',
		''
	])('is refused at %p, and the refusal says how to allow it', async (host) => {
		expect(await refusalForMailServer(host)).toContain(`${ALLOW_PRIVATE_MAIL_SERVERS_ENV}=true`);
	});

	it('is refused under a name that resolves to a private address, and accepted at a public one', async () => {
		resolvesTo('10.0.0.5');
		expect(await refusalForMailServer('mail.example.com')).toBeDefined();
		resolvesTo(PUBLIC);
		expect(await refusalForMailServer('mail.example.com')).toBeUndefined();
		expect(await refusalForMailServer(PUBLIC)).toBeUndefined();
	});

	it('is accepted while its name does not resolve: it may be down', async () => {
		jest.spyOn(dnsPromises, 'lookup').mockRejectedValue(new Error('ENOTFOUND'));
		expect(await refusalForMailServer('mail.example.com')).toBeUndefined();
	});

	it("may be the installation's own, or any once the operator allows it", async () => {
		environment.smtpConfig.host = 'relay.internal';
		expect(await refusalForMailServer('Relay.internal')).toBeUndefined();
		expect(mailSocketFor({ host: 'relay.internal', isPublicHostOnly: true })).toBeUndefined();
		expect(await refusalForMailServer('other.internal')).toBeDefined();

		process.env[ALLOW_PRIVATE_MAIL_SERVERS_ENV] = 'true';
		expect(await refusalForMailServer('other.internal')).toBeUndefined();
		expect(mailSocketFor({ host: '10.0.0.5', isPublicHostOnly: true })).toBeUndefined();
	});

	it('is not connected to when the name answers a private address to the connection only', async () => {
		resolvesTo(PUBLIC, '127.0.0.1');
		expect(await refusalForMailServer('mail.example.com')).toBeUndefined();
		expect(await open('mail.example.com', port)).toMatchObject({ code: 'EMAILSERVERREFUSED' });
		expect(await open('127.0.0.1', port)).toMatchObject({ code: 'EMAILSERVERREFUSED' });
		expect(connections).toBe(0);
	});

	it('fails as the mail library does when it cannot be reached, so the mail is tried again', async () => {
		const notFound = Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
		jest.spyOn(dns, 'lookup').mockImplementation(((_host: string, _options: unknown, callback: Function) =>
			callback(notFound)) as never);
		expect(await open('mail.example.com', port)).toMatchObject({
			code: 'ESOCKET',
			originalCode: 'ENOTFOUND',
			command: 'CONN'
		});
	});

	describe('saved before the rule', () => {
		const older = { id: 'older', host: 'mail.example.com' };

		function connectWith(opener: MailSocketOpener | undefined, host = older.host) {
			return open(host, port, opener);
		}

		it('goes on working on a private network', async () => {
			resolvesTo('127.0.0.1');
			const holdToRule = jest.fn(async () => undefined);
			expect(await connectWith(mailSocketFor(older, holdToRule))).toBeNull();
			expect(await connectWith(mailSocketFor({ id: 'b', host: '127.0.0.1' }, holdToRule), '127.0.0.1')).toBeNull();
			expect(await connectWith(mailSocketFor({ id: 'c', host: 'localhost' }, holdToRule), 'localhost')).toBeNull();
			expect(holdToRule).not.toHaveBeenCalled();
		});

		it('is held to it once it was seen at a public address, from that connection on', async () => {
			resolvesTo('127.0.0.1');
			const isRefusedAddress = jest.spyOn(addresses, 'isRefusedAddress').mockReturnValue(false);
			const holdToRule = jest.fn(async () => undefined);
			const opener = mailSocketFor(older, holdToRule);
			expect(await connectWith(opener)).toBeNull();
			expect(holdToRule).toHaveBeenCalledTimes(1);

			isRefusedAddress.mockReturnValue(true);
			const before = connections;
			expect(await connectWith(opener)).toMatchObject({ code: 'EMAILSERVERREFUSED' });
			const held = mailSocketFor({ ...older, isPublicHostOnly: true });
			expect(await connectWith(held)).toMatchObject({ code: 'EMAILSERVERREFUSED' });
			expect(connections).toBe(before);
			expect(holdToRule).toHaveBeenCalledTimes(1);
		});
	});
});
