import * as nodemailer from 'nodemailer';
import { ISMTPConfig } from '@gauzy/common';
import { environment } from '@gauzy/config';
import { IVerifySMTPTransport } from '@gauzy/contracts';
import { MailSocketOpener } from './mail-server-policy';

/** The longest delay a timer takes. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** A timeout in milliseconds from the environment, else the default. */
function timeoutOf(name: string, defaultMs: number): number {
	const value = Number(process.env[name]);
	const isUsable = Number.isInteger(value) && value > 0 && value <= MAX_TIMEOUT_MS;
	return isUsable ? value : defaultMs;
}

/**
 * How long a mail server may take, so one that stops answering does not hold its sender. Nodemailer's own limits are 2
 * minutes to connect, 30 seconds to greet and 10 minutes of silence. The silence allowed here covers a server that checks
 * a message before it accepts it: giving up during that check would send the message twice.
 */
function mailServerTimeouts() {
	return {
		connectionTimeout: timeoutOf('MAIL_CONNECTION_TIMEOUT_MS', 60 * 1000),
		greetingTimeout: timeoutOf('MAIL_GREETING_TIMEOUT_MS', 30 * 1000),
		socketTimeout: timeoutOf('MAIL_SOCKET_TIMEOUT_MS', 5 * 60 * 1000)
	};
}

/**
 * Email utils functions.
 */
export class SMTPUtils {
	/** Normalize secure flag by port and explicit configuration */
	public static normalizeSecure(port?: number, secure?: boolean): boolean {
		const p = port ?? 587;
		if (p === 465) return true; // implicit TLS
		if (p === 587) return false; // always STARTTLS on submission port
		return !!secure; // other ports: respect provided value
	}
	/**
	 * Returns the default SMTP transporter configuration based on the environment.
	 * @param auth Whether to include the authentication details in the configuration.
	 * @returns An SMTP configuration object.
	 */
	public static defaultSMTPTransporter(auth: boolean = true): ISMTPConfig {
		const smtpConfig: ISMTPConfig = environment.smtpConfig; // Assuming environment.smtpConfig holds your SMTP configuration

		const smtp: Partial<ISMTPConfig> = {
			fromAddress: smtpConfig.fromAddress,
			host: smtpConfig.host,
			port: smtpConfig.port,
			secure: smtpConfig.secure
		};

		if (auth) {
			smtp.auth = {
				user: smtpConfig.auth.user,
				pass: smtpConfig.auth.pass
			};
		}

		// Construct and return the SMTP configuration object
		return smtp as ISMTPConfig;
	}
	/**
	 * Verifies the configuration of an SMTP transporter.
	 * @param config The configuration object for the SMTP transporter.
	 * @param getSocket How to connect, for a tenant's own server (`mailSocketFor`).
	 * @returns A Promise that resolves to true if the configuration is valid, or false if there's an error.
	 */
	public static async verifyTransporter(config: IVerifySMTPTransport, getSocket?: MailSocketOpener): Promise<boolean> {
		try {
			const port = config.port || 587;
			// Port 465 => implicit TLS; otherwise respect provided secure value
			const secure = SMTPUtils.normalizeSecure(port, config.secure);
			const transporter = nodemailer.createTransport({
				host: config.host,
				port,
				secure,
				requireTLS: port === 587 ? true : undefined,
				tls: port === 587 && !secure ? { servername: config.host } : undefined,
				auth: {
					user: config.username,
					pass: config.password
				},
				...mailServerTimeouts(),
				...(getSocket ? { getSocket } : {})
			},
			// The sender is a message default (nodemailer 10 types it as such, not as a transport option).
			{ from: config.fromAddress });
			// Verify the transporter
			return await transporter.verify(); // Configuration is valid / invalid;
		} catch (error) {
			console.log('Error while verifying nodemailer transport: %s', error?.message);
			return false;
		}
	}

	/**
	 *
	 * @param config
	 */
	public static convertSmtpToTransporter(config: ISMTPConfig): IVerifySMTPTransport {
		/** */
		const normalizedPort = config?.port ?? 587;
		// Normalize secure flag using helper (465 => true, otherwise respect provided secure)
		const normalizedSecure = SMTPUtils.normalizeSecure(normalizedPort, config?.secure);
		const transport: IVerifySMTPTransport = {
			host: config?.host,
			port: normalizedPort,
			secure: normalizedSecure,
			username: config?.auth.user,
			password: config?.auth.pass,
			fromAddress: config?.fromAddress
		};
		// console.log('SMTP config to transporter configuration: %s', transport);
		return transport;
	}

	/** Build Nodemailer transport options from ISMTPConfig with proper STARTTLS/TLS semantics */
	public static buildTransportFromSMTPConfig(config: ISMTPConfig, getSocket?: MailSocketOpener) {
		const port = config?.port ?? 587;
		let secure = SMTPUtils.normalizeSecure(port, config?.secure);
		if (port === 587 && secure === true) {
			secure = false; // enforce STARTTLS on 587
		}
		return {
			...mailServerTimeouts(),
			...config,
			...(getSocket ? { getSocket } : {}),
			port,
			secure,
			requireTLS: port === 587 ? true : undefined,
			tls: port === 587 && secure === false ? { servername: config.host } : undefined
		};
	}
}
