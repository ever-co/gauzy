import { BadRequestException, Injectable } from '@nestjs/common';
import { FindOptionsWhere, IsNull, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ISMTPConfig } from '@gauzy/common';
import { ICustomSmtp, ICustomSmtpFindInput, ID, IVerifySMTPTransport } from '@gauzy/contracts';
import { isEmpty } from '@gauzy/utils';
import { TenantAwareCrudService } from './../core/crud';
import { IPartialEntity } from './../core/crud/icrud.service';
import { MultiORMEnum } from './../core/utils';
import { SMTPUtils } from './../email-send/utils';
import { mailSocketFor, refusalForMailServer } from './../email-send/mail-server-policy';
import { CustomSmtp } from './custom-smtp.entity';
import { TypeOrmCustomSmtpRepository } from './repository/type-orm-custom-smtp.repository';
import { MikroOrmCustomSmtpRepository } from './repository/mikro-orm-custom-smtp.repository';

@Injectable()
export class CustomSmtpService extends TenantAwareCrudService<CustomSmtp> {
	constructor(
		readonly typeOrmCustomSmtpRepository: TypeOrmCustomSmtpRepository,
		readonly mikroOrmCustomSmtpRepository: MikroOrmCustomSmtpRepository
	) {
		super(typeOrmCustomSmtpRepository, mikroOrmCustomSmtpRepository);
	}

	/**
	 * Retrieves SMTP settings for a given tenant/organization.
	 *
	 * @param {ICustomSmtpFindInput} query - The query parameters containing organizationId.
	 * @returns {Promise<ICustomSmtp | ISMTPConfig>} - The SMTP settings or default settings if an error occurs.
	 */
	public async getSmtpSetting(query: ICustomSmtpFindInput): Promise<ICustomSmtp | ISMTPConfig> {
		const { organizationId } = query;

		try {
			return await this.findOneByOptions({
				where: { organizationId: isEmpty(organizationId) ? IsNull() : organizationId },
				order: { createdAt: 'DESC' }
			});
		} catch {
			// Return default SMTP settings if an error occurs
			return SMTPUtils.defaultSMTPTransporter(false);
		}
	}

	/**
	 * Saves a configuration, whose mail server must have a public address.
	 *
	 * @throws BadRequestException when it has a private one.
	 */
	public override async create(input: IPartialEntity<CustomSmtp>): Promise<CustomSmtp> {
		await this.assertPublicMailServer(input.host as string);
		return await super.create({ ...input, isPublicHostOnly: true });
	}

	/**
	 * Changes a configuration. Its mail server is checked when it changes: one saved on a private network before that
	 * was refused can still get a new password.
	 *
	 * @throws BadRequestException when the new server has a private address.
	 */
	public override async update(
		id: string | FindOptionsWhere<CustomSmtp>,
		input: QueryDeepPartialEntity<CustomSmtp>
	): Promise<CustomSmtp | UpdateResult> {
		const { host, port, ...rest } = input;
		const namesServer = host !== undefined || port !== undefined;
		if (!namesServer) {
			return await super.update(id, rest);
		}
		const saved = typeof id === 'string' ? await this.findOneByIdString(id) : await this.findOneByWhereOptions(id);
		const server = { host: host ?? saved.host, port: port ?? saved.port };
		const isSameServer = server.host === saved.host && Number(server.port) === Number(saved.port);
		if (isSameServer) {
			return await super.update(id, rest);
		}
		await this.assertPublicMailServer(server.host as string);
		return await super.update(id, { ...input, isPublicHostOnly: true });
	}

	/** Holds an older configuration to a public mail server from now on (see `mailSocketFor`). */
	public async holdToPublicHost(id: ID): Promise<void> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				await this.mikroOrmCustomSmtpRepository.nativeUpdate({ id }, { isPublicHostOnly: true });
				break;
			case MultiORMEnum.TypeORM:
				await this.typeOrmCustomSmtpRepository.update({ id }, { isPublicHostOnly: true });
				break;
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	private async assertPublicMailServer(host: string): Promise<void> {
		const refusal = await refusalForMailServer(host);
		if (refusal) {
			throw new BadRequestException(refusal);
		}
	}

	/** The caller's configuration of this server from before private addresses were refused, if there is one. */
	private async findOlderConfiguration({ host, port }: IVerifySMTPTransport): Promise<CustomSmtp | undefined> {
		const configurations = await this.find({ where: { host, port } });
		return configurations.find((configuration) => !configuration.isPublicHostOnly);
	}

	/**
	 * Verifies SMTP configuration
	 *
	 * @param configuration
	 * @returns
	 * @throws BadRequestException when the mail server has a private address, before anything connects to it.
	 */
	public async verifyTransporter(transport: IVerifySMTPTransport): Promise<boolean> {
		const older = await this.findOlderConfiguration(transport);
		if (!older) {
			await this.assertPublicMailServer(transport.host);
		}
		const server = older ?? { host: transport.host, isPublicHostOnly: true };
		const getSocket = mailSocketFor(server, () => this.holdToPublicHost(older.id));
		try {
			return !!(await SMTPUtils.verifyTransporter(transport, getSocket));
		} catch (error) {
			console.log('Error while verifying nodemailer transport: %s', error?.message);
			return false;
		}
	}
}
