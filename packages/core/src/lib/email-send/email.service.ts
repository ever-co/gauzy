import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import { FindOptionsWhere, IsNull, MoreThanOrEqual, Not } from 'typeorm';
import { IAppIntegrationConfig } from '@gauzy/common';
import {
	IInviteEmployeeModel,
	IInviteUserModel,
	IOrganization,
	IOrganizationContact,
	LanguagesEnum,
	IJoinEmployeeModel,
	ITimesheet,
	IEmailHistory,
	IUser,
	IInvite,
	IInviteTeamMemberModel,
	IOrganizationTeam,
	IOrganizationTeamJoinRequest,
	EmailTemplateEnum,
	IResendEmailInput,
	EmailStatusEnum,
	ITenant,
	ID
} from '@gauzy/contracts';
import { environment as env } from '@gauzy/config';
import { deepMerge } from '@gauzy/utils';
import { allowedEmailBaseUrl, warnRejectedEmailLink, withAllowedEmailLinks } from '../auth/email-link-origin';
import { RequestContext } from '../core/context';
import { printEmailCodeInLocalDevelopment } from '../logger';
import { EmailSendService } from './../email-send/email-send.service';
import { readAffectedRows } from '../database/database.helper';
import { isEmailOfBlockedDomain } from './email-blocked-domain';
import { describeEmailSendError } from './email-send-error';
import {
	classifyEmailSendError,
	EMAIL_RETRY_MAX_ATTEMPTS,
	emailRetryDueAt,
	emailRetryInFlightUntil,
	emailSendErrorCode,
	isEmailRetryEnabled,
	isEmailRetryTemplate,
	isReproducibleEmailMessage,
	smtpTransportOf
} from './email-retry.policy';
import { Organization, EmailHistory } from './../core/entities/internal';
import { TypeOrmEmailHistoryRepository } from './../email-history/repository/type-orm-email-history.repository';
import { TypeOrmEmailTemplateRepository } from './../email-template/repository/type-orm-email-template.repository';
import { TypeOrmOrganizationRepository } from './../organization/repository/type-orm-organization.repository';
import { formatInvoiceDay } from '../invoice/invoice-date.util';

const DISALLOW_EMAIL_SERVER_DOMAIN: string[] = ['@example.com'];

/** One line of an order as its confirmation email lists it, each figure as the buyer's language writes it. */
export interface IOrderConfirmationEmailLine {
	title: string;
	quantity: string;
	amount: string;
}

/** What the order confirmation email says, each amount already written as the buyer's language writes it. */
export interface IOrderConfirmationEmail {
	languageCode: LanguagesEnum;
	email: string;
	/** The order's organization, whose mail settings the email goes through and whose name it is signed with. */
	organizationId: ID;
	tenantId: ID;
	orderNumber: string;
	placedAt?: Date | string | null;
	customerName?: string | null;
	currency: string;
	lines: IOrderConfirmationEmailLine[];
	subtotal: string;
	/** Absent when the order carries no discount, which the template then leaves out. */
	discount?: string | null;
	/** Absent when the order carries no delivery charge, which the template then leaves out. */
	shipping?: string | null;
	tax: string;
	total: string;
}

/**
 * Headers for emails that carry a sign-in or verification secret in a link.
 *
 * Postmark rewrites every link for click tracking when the server has TrackLinks on (ours: HtmlAndText),
 * and stores the original URL - token, address and all - as the click's OriginalLink. `X-PM-TrackLinks:
 * None` turns that off for one message. Other providers ignore the header.
 */
const NO_LINK_TRACKING_HEADERS = {
	'X-PM-TrackLinks': 'None',
	// The same for the other providers an SMTP relay is commonly backed by (each ignores the others').
	'X-Mailgun-Track': 'no',
	'X-Mailgun-Track-Clicks': 'no',
	'X-SMTPAPI': JSON.stringify({ filters: { clicktrack: { settings: { enable: 0 } } } })
};

/**
 * What a send that failed before the server accepted it leaves for its automatic retry (see `email-retry.policy.ts`):
 * the message exactly as it went to the transport, why it failed, and whose mail settings it went through.
 */
interface IEmailRetryDraft {
	subject: string;
	html: string;
	/** `emailSendErrorCode` of the failure. */
	errorCode: string;
	/** The organization and tenant whose mail settings the send went through; the retry goes through the same. */
	organizationId: ID | null;
	tenantId: ID | null;
}

/** An `Email` instance as far as a retryable send uses it. */
interface IRetryableEmailInstance {
	send(options: unknown): Promise<any>;
	/** email-templates' own rendering step, which `send` runs before it hands the message to the transport. */
	renderAll?(template: string, locals?: unknown, message?: unknown): Promise<Record<string, unknown>>;
}

@Injectable()
export class EmailService {
	private readonly logger = new Logger(EmailService.name);

	constructor(
		readonly typeOrmEmailHistoryRepository: TypeOrmEmailHistoryRepository,
		readonly typeOrmEmailTemplateRepository: TypeOrmEmailTemplateRepository,
		readonly typeOrmOrganizationRepository: TypeOrmOrganizationRepository,
		readonly emailSendService: EmailSendService
	) {}

	/**
	 * The base URL an email's links are built on: the caller's origin (the request's `Origin` header
	 * or an `originalUrl`) when this deployment serves it, otherwise `CLIENT_BASE_URL`.
	 * See `auth/email-link-origin.ts`.
	 *
	 * @param originUrl The origin the caller supplied, if any.
	 */
	private emailBaseUrl(originUrl?: string): string {
		return allowedEmailBaseUrl(originUrl, env.clientBaseUrl);
	}

	/**
	 * `integration` with every link (`appLink`, `companyLink`, ...) on an origin this deployment does
	 * not serve replaced by the configured one. See `auth/email-link-origin.ts`.
	 *
	 * @param integration The integration values for a template.
	 * @param template Only for the log line.
	 */
	private withAllowedLinks<T>(integration: T, template: string): T {
		return withAllowedEmailLinks(integration, warnRejectedEmailLink(this.logger, `the "${template}" email`));
	}

	/**
	 * Whether an address is of a domain this platform never emails: every email to it is dropped without an error.
	 *
	 * @param email - The recipient.
	 */
	isOfBlockedDomain(email: string): boolean {
		return isEmailOfBlockedDomain(email, DISALLOW_EMAIL_SERVER_DOMAIN);
	}

	/**
	 *
	 * @param languageCode
	 * @param email
	 * @param contactName
	 * @param invoiceNumber
	 * @param amount
	 * @param currency
	 * @param organization
	 * @param originUrl
	 */
	async sendPaymentReceipt(
		languageCode: LanguagesEnum,
		email: string,
		contactName: string,
		invoiceNumber: number,
		amount: number,
		currency: string,
		organization: IOrganization,
		originUrl: string
	) {
		const tenantId = RequestContext.currentTenantId();
		const { id: organizationId, name: organizationName } = organization;
		const clientBaseUrl = this.emailBaseUrl(originUrl);

		const sendOptions = {
			template: EmailTemplateEnum.PAYMENT_RECEIPT,
			message: {
				to: email
			},
			locals: {
				locale: languageCode,
				host: clientBaseUrl,
				contactName,
				invoiceNumber,
				amount,
				currency,
				organizationId,
				tenantId,
				organizationName
			}
		};

		const body = {
			templateName: sendOptions.template,
			email: sendOptions.message.to,
			languageCode,
			organization,
			message: ''
		};

		const isEmailBlocked = isEmailOfBlockedDomain(body.email, DISALLOW_EMAIL_SERVER_DOMAIN);
		if (!isEmailBlocked) {
			try {
				const instance = await this.emailSendService.getEmailInstance({ organizationId, tenantId });
				const sendResult = await instance.send(sendOptions);

				body.message = sendResult.originalMessage;
			} catch (error) {
				this.logger.error(
					`Payment receipt ${invoiceNumber} could not be sent: ${describeEmailSendError(error)}`
				);
				throw new BadRequestException(
					`Error while sending payment receipt ${invoiceNumber}: ${error?.message}`
				);
			} finally {
				await this.createEmailRecord(body);
			}
		}
	}

	/**
	 *
	 * @param languageCode
	 * @param email
	 * @param base64
	 * @param invoiceNumber
	 * @param invoiceId
	 * @param isEstimate
	 * @param token
	 * @param originUrl
	 * @param organization
	 * @param publicToken The token of the invoice's public page, which the email of an invoice links to. An estimate's
	 * email links to its accept and decline pages instead.
	 * @returns Whether the email was handed to the mail transport: false for an address of a domain the platform never
	 * emails, which is not sent.
	 */
	async emailInvoice(
		languageCode: LanguagesEnum,
		email: string,
		base64: string,
		invoiceNumber: number,
		invoiceId: string,
		isEstimate: boolean,
		token: any,
		origin: string,
		organization: IOrganization,
		publicToken?: string | null
	): Promise<boolean> {
		const tenantId = RequestContext.currentTenantId();
		const { id: organizationId } = organization;
		const baseUrl = this.emailBaseUrl(origin);
		const sendOptions = {
			template: isEstimate ? EmailTemplateEnum.EMAIL_ESTIMATE : EmailTemplateEnum.EMAIL_INVOICE,
			message: {
				to: `${email}`,
				attachments: [
					{
						filename: `${isEstimate ? 'Estimate' : 'Invoice'}-${invoiceNumber}.pdf`,
						content: base64,
						encoding: 'base64'
					}
				]
			},
			locals: {
				tenantId,
				organizationId,
				locale: languageCode,
				host: baseUrl,
				acceptUrl: `${baseUrl}#/auth/estimate/?token=${token}&id=${invoiceId}&action=accept&email=${email}`,
				rejectUrl: `${baseUrl}#/auth/estimate/?token=${token}&id=${invoiceId}&action=reject&email=${email}`,
				// The invoice's public page, the same route the payment reminders link to
				invoiceUrl: !isEstimate && publicToken ? `${baseUrl}#/share/invoices/${invoiceId}/${publicToken}` : ''
			}
		};
		const body = {
			templateName: sendOptions.template,
			email: sendOptions.message.to,
			languageCode,
			organization,
			message: ''
		};
		const isEmailBlocked = isEmailOfBlockedDomain(body.email, DISALLOW_EMAIL_SERVER_DOMAIN);
		if (!isEmailBlocked) {
			try {
				const instance = await this.emailSendService.getEmailInstance({ organizationId, tenantId });
				const send = await instance.send(sendOptions);

				body['message'] = send.originalMessage;
			} catch (error) {
				this.logger.error(
					`Invoice / estimate email ${invoiceNumber} could not be sent: ${describeEmailSendError(error)}`
				);
				throw new BadRequestException(`Error while sending email invoice ${invoiceNumber}: ${error?.message}`);
			} finally {
				await this.createEmailRecord(body);
			}
		}
		return !isEmailBlocked;
	}

	/**
	 * Tells the team member who created an estimate that the client accepted or declined it from the estimate email
	 * (`estimate-answered`), with a link to the estimate, or to the draft invoice an acceptance turned it into where the
	 * organization converts accepted estimates.
	 *
	 * The answer comes over a public link, so nothing is read from the request context: the tenant is the
	 * organization's. A failure is logged and filed in the email history, never raised: the client's answer is saved
	 * whether or not the email goes.
	 *
	 * @param input - The recipient, the organization and what the email says.
	 */
	async sendEstimateAnswered(input: {
		languageCode: LanguagesEnum;
		email: string;
		user?: IUser;
		organization: IOrganization;
		invoiceId: ID;
		invoiceNumber: number;
		isAccepted: boolean;
		/** Whether the acceptance turned the estimate into a draft invoice (the organization converts accepted estimates). */
		isConverted?: boolean;
		contactName?: string | null;
		contactEmail?: string | null;
		amount?: string | null;
		currency?: string | null;
	}): Promise<void> {
		const { languageCode, email, user, organization, invoiceId, invoiceNumber, isAccepted } = input;
		const { id: organizationId, tenantId, name: organizationName } = organization;
		const host = this.emailBaseUrl();

		const sendOptions = {
			template: EmailTemplateEnum.ESTIMATE_ANSWERED,
			message: {
				to: email
			},
			locals: {
				// The deployment's name, logo and links, which the layout's header and footer show
				...env.appIntegrationConfig,
				locale: languageCode,
				host,
				organizationId,
				tenantId,
				organizationName,
				invoiceNumber,
				isAccepted,
				isConverted: Boolean(input.isConverted),
				contactName: input.contactName ?? '',
				contactEmail: input.contactEmail ?? '',
				amount: input.amount ?? '',
				currency: input.currency ?? '',
				estimateUrl: `${host}#/pages/accounting/invoices/estimates/view/${invoiceId}`,
				invoiceUrl: `${host}#/pages/accounting/invoices/view/${invoiceId}`
			}
		};

		const body = {
			templateName: sendOptions.template,
			email,
			languageCode,
			organization,
			user,
			message: ''
		};

		const isEmailBlocked = isEmailOfBlockedDomain(email, DISALLOW_EMAIL_SERVER_DOMAIN);
		if (isEmailBlocked) {
			return;
		}
		try {
			const instance = await this.emailSendService.getEmailInstance({ organizationId, tenantId });
			const sendResult = await this.sendKeepingRetry(instance, sendOptions, body, { organizationId, tenantId });
			body.message = sendResult.originalMessage;
		} catch (error) {
			this.logger.error(
				`The answer to estimate ${invoiceNumber} could not be emailed: ${describeEmailSendError(error)}`
			);
		} finally {
			await this.createEmailRecord(body);
		}
	}

	/**
	 * Reminds the client of an unpaid invoice that it is due soon, or overdue (`invoice-reminder`): to the address the
	 * invoice was emailed to, in the language it was emailed in, with the invoice attached again as a PDF when one could
	 * be generated, and a link to its public page when the organization shared one.
	 *
	 * Sent by the payment reminder sweep, so nothing is read from a request: the tenant is the organization's. Every
	 * attempt is filed in the email history, which is where the organization sees its reminders. A failure is logged and
	 * raised, so the sweep gives the reminder back and tries it again.
	 *
	 * @param input - The recipient, the organization and what the email says.
	 * @returns Whether the email was handed to the mail transport: false for an address of a domain this platform never
	 * emails, to which nothing is sent.
	 */
	async sendInvoiceReminder(input: {
		languageCode: LanguagesEnum;
		email: string;
		organization: IOrganization;
		invoiceId: ID;
		invoiceNumber: number;
		/** Past the due date, or before it. */
		isOverdue: boolean;
		/** The due date, as the organization writes a day. */
		dueDate: string;
		/** What is left to pay, as the language writes an amount. */
		amountDue: string;
		currency?: string | null;
		contactName?: string | null;
		/** The token of the invoice's public page, when the organization generated a link to it. */
		publicToken?: string | null;
		/** The invoice as a base64 PDF, when one could be generated. */
		pdf?: string | null;
	}): Promise<boolean> {
		const { languageCode, email, organization, invoiceId, invoiceNumber, publicToken, pdf } = input;
		const { id: organizationId, tenantId, name: organizationName } = organization;
		const host = this.emailBaseUrl();

		const sendOptions = {
			template: EmailTemplateEnum.INVOICE_REMINDER,
			message: {
				to: email,
				...(pdf
					? { attachments: [{ filename: `Invoice-${invoiceNumber}.pdf`, content: pdf, encoding: 'base64' }] }
					: {})
			},
			locals: {
				// The deployment's name, logo and links, which the layout's header and footer show
				...env.appIntegrationConfig,
				locale: languageCode,
				host,
				organizationId,
				tenantId,
				organizationName,
				invoiceNumber,
				isOverdue: input.isOverdue,
				dueDate: input.dueDate,
				amountDue: input.amountDue,
				currency: input.currency ?? '',
				contactName: input.contactName ?? '',
				// The invoice's public page, which the app serves at the link the organization generated
				invoiceUrl: publicToken ? `${host}#/share/invoices/${invoiceId}/${publicToken}` : '',
				isPdfAttached: Boolean(pdf)
			}
		};

		const isEmailBlocked = isEmailOfBlockedDomain(email, DISALLOW_EMAIL_SERVER_DOMAIN);
		if (isEmailBlocked) {
			return false;
		}

		const body = {
			templateName: sendOptions.template,
			email,
			languageCode,
			organization,
			message: ''
		};
		try {
			const instance = await this.emailSendService.getEmailInstance({ organizationId, tenantId });
			const sendResult = await instance.send(sendOptions);
			body.message = sendResult.originalMessage;
			return true;
		} catch (error) {
			this.logger.error(
				`The payment reminder of invoice ${invoiceNumber} could not be emailed: ${describeEmailSendError(error)}`
			);
			throw error;
		} finally {
			await this.createEmailRecord(body);
		}
	}

	/**
	 * Confirms an order to its buyer (`order-confirmation`): the order number, the day it was placed, its lines and its
	 * totals, through the organization's mail settings and in the buyer's language.
	 *
	 * Nothing is read from a request: the tenant and the organization are the order's, so the same call serves a user's
	 * request and a pass without one. Every attempt is filed in the organization's email history. A failure is logged and
	 * raised, so the caller can say the email did not go.
	 *
	 * @param input - The recipient, the order's organization and what the email says.
	 * @returns Whether the email was handed to the mail transport: false for an address of a domain this platform never
	 * emails, to which nothing is sent.
	 * @throws NotFoundException when the tenant has no such organization.
	 */
	async sendOrderConfirmation(input: IOrderConfirmationEmail): Promise<boolean> {
		const { languageCode, email, orderNumber } = input;

		if (isEmailOfBlockedDomain(email, DISALLOW_EMAIL_SERVER_DOMAIN)) {
			return false;
		}

		const organization = await this.typeOrmOrganizationRepository.findOneBy({
			id: input.organizationId,
			tenantId: input.tenantId
		});
		if (!organization) {
			throw new NotFoundException(`The organization of order ${orderNumber} was not found.`);
		}

		const sendOptions = {
			template: EmailTemplateEnum.ORDER_CONFIRMATION,
			message: {
				to: email
			},
			locals: this.orderConfirmationLocals(input, organization)
		};
		const body = {
			templateName: sendOptions.template,
			email,
			languageCode,
			organization,
			message: ''
		};
		try {
			const instance = await this.emailSendService.getEmailInstance({
				organizationId: organization.id,
				tenantId: organization.tenantId
			});
			const sendResult = await instance.send(sendOptions);
			body.message = sendResult.originalMessage;
			return true;
		} catch (error) {
			this.logger.error(
				`The confirmation of order ${orderNumber} could not be emailed: ${describeEmailSendError(error)}`
			);
			throw error;
		} finally {
			await this.createEmailRecord(body);
		}
	}

	/**
	 * What the `order-confirmation` template reads. A value the order does not state is sent empty, and the template
	 * leaves out its row.
	 */
	private orderConfirmationLocals(input: IOrderConfirmationEmail, organization: IOrganization) {
		return {
			// The deployment's name, logo and links, which the layout's header and footer show
			...env.appIntegrationConfig,
			locale: input.languageCode,
			organizationId: organization.id,
			tenantId: organization.tenantId,
			organizationName: organization.name,
			orderNumber: input.orderNumber,
			placedOn: this.orderDayOf(input.placedAt, organization),
			customerName: input.customerName ?? '',
			currency: input.currency,
			lines: input.lines,
			subtotal: input.subtotal,
			discount: input.discount ?? '',
			shipping: input.shipping ?? '',
			tax: input.tax,
			total: input.total
		};
	}

	/** The day an order was placed, as the organization writes a day; empty when the order does not say. */
	private orderDayOf(placedAt: Date | string | null | undefined, organization: IOrganization): string {
		if (!placedAt) {
			return '';
		}
		return formatInvoiceDay(placedAt, organization);
	}

	/**
	 * Sends an invitation email to an organization contact.
	 *
	 * @param organizationContact - The contact to invite.
	 * @param inviterUser - The user sending the invitation.
	 * @param organization - The organization details.
	 * @param invite - The invitation details containing the token.
	 * @param languageCode - The locale for the email.
	 * @param originUrl - Optional override for the base URL.
	 * @returns {Promise<void>}
	 */
	async inviteOrganizationContact(
		organizationContact: IOrganizationContact,
		inviterUser: IUser,
		organization: IOrganization,
		invite: IInvite,
		languageCode: LanguagesEnum,
		originUrl?: string
	): Promise<void> {
		const baseUrl = this.emailBaseUrl(originUrl);
		const { id: organizationId, tenantId = RequestContext.currentTenantId() } = organization;
		const { primaryEmail } = organizationContact;

		// Define the email sending options.
		const sendOptions = {
			template: EmailTemplateEnum.INVITE_ORGANIZATION_CLIENT,
			message: {
				to: primaryEmail
			},
			locals: {
				locale: languageCode,
				name: organizationContact.name,
				host: baseUrl,
				id: organizationContact.id,
				inviterName: inviterUser ? inviterUser.name || '' : '',
				organizationName: organization.name,
				organizationId,
				tenantId,
				generatedUrl: `${baseUrl}#/auth/accept-client-invite?email=${primaryEmail}&token=${invite.token}`
			}
		};

		// Prepare the body for the email record.
		const body = {
			templateName: sendOptions.template,
			email: sendOptions.message.to,
			languageCode,
			message: '',
			organization
		};
		printEmailCodeInLocalDevelopment(
			this.logger,
			'Client invitation link',
			primaryEmail,
			sendOptions.locals.generatedUrl
		);

		// Check if the email domain is allowed.
		const match = isEmailOfBlockedDomain(body.email, DISALLOW_EMAIL_SERVER_DOMAIN);

		if (!match) {
			try {
				// Get an email instance and send the email.
				const instance = await this.emailSendService.getEmailInstance({ organizationId, tenantId });
				const send = await instance.send(sendOptions);
				body.message = send.originalMessage;
			} catch (error) {
				this.logger.error(
					`Organization contact invitation could not be sent: ${describeEmailSendError(error)}`
				);
				throw new BadRequestException(`Error while sending invite organization contact: ${error?.message}`);
			} finally {
				await this.createEmailRecord(body);
			}
		}
	}

	/**
	 * Invites a user by sending an email using the provided invite model.
	 *
	 * @param inviteUserModel - The invite model containing user and organization details.
	 * @returns A promise that resolves when the invitation email has been sent and the record created.
	 */
	async inviteUser(inviteUserModel: IInviteUserModel) {
		const { email, role, organization, registerUrl, originUrl, languageCode, invitedByUser } = inviteUserModel;
		const { id: organizationId, tenantId = RequestContext.currentTenantId() } = organization;

		// Define the email sending options.
		const sendOptions = {
			template: EmailTemplateEnum.INVITE_USER,
			message: {
				to: email
			},
			locals: {
				locale: languageCode,
				role,
				organizationName: organization.name,
				organizationId,
				tenantId,
				generatedUrl: registerUrl,
				host: this.emailBaseUrl(originUrl)
			}
		};

		// Prepare the body for the email record.
		const body = {
			templateName: sendOptions.template,
			email: sendOptions.message.to,
			languageCode,
			message: '',
			organization,
			user: invitedByUser
		};
		printEmailCodeInLocalDevelopment(this.logger, 'Invitation link', email, registerUrl);

		// Check if the email domain is allowed.
		const match = isEmailOfBlockedDomain(body.email, DISALLOW_EMAIL_SERVER_DOMAIN);

		if (!match) {
			try {
				// Get an email instance and send the email.
				const instance = await this.emailSendService.getEmailInstance({ organizationId, tenantId });
				const send = await instance.send(sendOptions);
				body.message = send.originalMessage;
			} catch (error) {
				this.logger.error(`User invitation could not be sent: ${describeEmailSendError(error)}`);
				throw new BadRequestException(`Error while sending invite user: ${error?.message}`);
			} finally {
				await this.createEmailRecord(body);
			}
		}
	}

	/**
	 * Invite team members by sending an email with the invite details.
	 *
	 * @param invite - The invite model containing team member invite details.
	 * @returns A promise that resolves when the invitation email is sent and recorded.
	 */
	public async inviteTeamMember(invite: IInviteTeamMemberModel): Promise<void> {
		const { email, organization, languageCode, invitedByUser, teams, inviteCode, inviteLink, originUrl } = invite;
		const { id: organizationId, tenantId = RequestContext.currentTenantId() } = organization;

		// Define the email send options.
		const sendOptions = {
			template: EmailTemplateEnum.INVITE_GAUZY_TEAMS,
			message: {
				to: email
			},
			locals: {
				email,
				organizationId,
				tenantId,
				inviteCode,
				teams,
				inviteLink,
				locale: languageCode,
				host: this.emailBaseUrl(originUrl)
			}
		};

		// Prepare the email record body.
		const body = {
			templateName: sendOptions.template,
			email: sendOptions.message.to,
			languageCode,
			message: '',
			organization,
			user: invitedByUser
		};
		printEmailCodeInLocalDevelopment(this.logger, 'Team invitation code', email, inviteCode);
		printEmailCodeInLocalDevelopment(this.logger, 'Team invitation link', email, inviteLink);

		// Check if the email domain is disallowed.
		const match = isEmailOfBlockedDomain(body.email, DISALLOW_EMAIL_SERVER_DOMAIN);

		if (!match) {
			try {
				// Get an email instance and send the email.
				const instance = await this.emailSendService.getEmailInstance({ organizationId, tenantId });
				const send = await instance.send(sendOptions);
				body.message = send.originalMessage;
			} catch (error) {
				this.logger.error(`Team invitation could not be sent: ${describeEmailSendError(error)}`);
				throw new BadRequestException(`Error while sending invite team: ${error?.message}`);
			} finally {
				await this.createEmailRecord(body);
			}
		}
	}

	/**
	 * Invites an employee by sending an email using the provided invite model.
	 *
	 * @param inviteEmployeeModel - The model containing the details for the employee invite.
	 * @returns A promise that resolves when the invitation email has been sent and recorded.
	 */
	public async inviteEmployee(inviteEmployeeModel: IInviteEmployeeModel): Promise<void> {
		const { email, registerUrl, organization, originUrl, languageCode, invitedByUser } = inviteEmployeeModel;
		const { id: organizationId, tenantId = RequestContext.currentTenantId() } = organization;

		// Build email send options.
		const sendOptions = {
			template: EmailTemplateEnum.INVITE_EMPLOYEE,
			message: {
				to: email
			},
			locals: {
				locale: languageCode,
				organizationName: organization.name,
				organizationId,
				tenantId,
				generatedUrl: registerUrl,
				host: this.emailBaseUrl(originUrl)
			}
		};

		// Prepare the email record body.
		const body = {
			templateName: sendOptions.template,
			email: sendOptions.message.to,
			languageCode,
			message: '',
			organization,
			user: invitedByUser
		};
		printEmailCodeInLocalDevelopment(this.logger, 'Invitation link', email, registerUrl);

		// Check if the email domain is disallowed.
		const match = isEmailOfBlockedDomain(body.email, DISALLOW_EMAIL_SERVER_DOMAIN);

		if (!match) {
			try {
				// Get an email instance and send the email.
				const instance = await this.emailSendService.getEmailInstance({ organizationId, tenantId });
				const send = await instance.send(sendOptions);
				body.message = send.originalMessage;
			} catch (error) {
				this.logger.error(`Employee invitation could not be sent: ${describeEmailSendError(error)}`);
				throw new BadRequestException(`Error while sending invite employee email: ${error?.message}`);
			} finally {
				// Create the email record regardless of success or failure.
				await this.createEmailRecord(body);
			}
		}
	}

	/**
	 * Sends an email to accept an invitation for an employee.
	 *
	 * @param joinEmployeeModel - The model containing details for the employee's join invitation.
	 * @param originUrl - Optional origin URL to override the default client base URL.
	 * @returns A promise that resolves when the email has been sent and recorded.
	 */
	public async sendAcceptInvitationEmail(joinEmployeeModel: IJoinEmployeeModel, originUrl?: string): Promise<void> {
		const { email, employee, organization, languageCode } = joinEmployeeModel;
		const { id: organizationId, tenantId = RequestContext.currentTenantId() } = organization;

		// Define the email sending options.
		const sendOptions = {
			template: EmailTemplateEnum.EMPLOYEE_JOIN,
			message: {
				to: email
			},
			locals: {
				host: this.emailBaseUrl(originUrl),
				locale: languageCode,
				organizationName: organization.name,
				employeeName: employee.user.firstName
			}
		};

		// Prepare the email record body.
		const body = {
			templateName: sendOptions.template,
			email: sendOptions.message.to,
			languageCode,
			message: '',
			organization
		};

		// Check if the email domain is disallowed.
		const match = isEmailOfBlockedDomain(body.email, DISALLOW_EMAIL_SERVER_DOMAIN);

		if (!match) {
			try {
				// Get the email instance and send the email.
				const instance = await this.emailSendService.getEmailInstance({ organizationId, tenantId });
				const send = await this.sendKeepingRetry(instance, sendOptions, body, { organizationId, tenantId });
				body.message = send.originalMessage;
			} catch (error) {
				this.logger.error(`Invitation acceptance email could not be sent: ${describeEmailSendError(error)}`);
			} finally {
				// Log or persist the email record.
				await this.createEmailRecord(body);
			}
		}
	}

	/**
	 *
	 * @param user
	 * @param languageCode
	 * @param organizationId
	 * @param originUrl
	 * @param integration
	 */
	async welcomeUser(
		user: IUser,
		languageCode: LanguagesEnum,
		organizationId?: string,
		originUrl?: string,
		integration?: IAppIntegrationConfig
	) {
		let organization: Organization;
		if (organizationId) {
			organization = await this.typeOrmOrganizationRepository.findOneBy({
				id: organizationId
			});
		}
		const tenantId = organization ? organization.tenantId : RequestContext.currentTenantId();

		// Override the default config by merging in the provided values - except links on an origin
		// this deployment does not serve, which keep the configured value.
		const appIntegration = deepMerge(
			env.appIntegrationConfig,
			this.withAllowedLinks(integration, EmailTemplateEnum.WELCOME_USER)
		);

		const sendOptions = {
			template: EmailTemplateEnum.WELCOME_USER,
			message: {
				to: `${user.email}`
			},
			locals: {
				locale: languageCode,
				email: user.email,
				host: this.emailBaseUrl(originUrl),
				organizationId: organizationId || IsNull(),
				tenantId,
				...appIntegration
			}
		};

		try {
			const body = {
				templateName: sendOptions.template,
				email: sendOptions.message.to,
				languageCode,
				organization,
				message: ''
			};
			const match = isEmailOfBlockedDomain(body.email, DISALLOW_EMAIL_SERVER_DOMAIN);
			if (!match) {
				try {
					const instance = await this.emailSendService.getEmailInstance({ organizationId, tenantId });
					const send = await this.sendKeepingRetry(instance, sendOptions, body, { organizationId, tenantId });

					body['message'] = send.originalMessage;
				} catch (error) {
					this.logger.error(`Welcome email could not be sent: ${describeEmailSendError(error)}`);
				} finally {
					await this.createEmailRecord(body);
				}
			}
		} catch (error) {
			this.logger.error(`Welcome email could not be prepared: ${describeEmailSendError(error)}`);
		}
	}

	/**
	 * Send the email-verification link and code.
	 *
	 * Every attempt is now recorded in `email_sent` with `status` SENT or FAILED, and a failure is
	 * logged with the provider's error code and message (addresses masked) - until now a failed
	 * verification send left no row and only an unlabelled `console.error`, so a provider-side outage
	 * was invisible. The recorded row deliberately keeps the subject only: the body carries a live
	 * verification link and code, and `email_sent` content is readable (and re-sendable) from the
	 * tenant's email history.
	 *
	 * @param user The user to verify.
	 * @param verificationLink The link carrying the verification token.
	 * @param verificationCode The alternative code.
	 * @param integration Branding / link overrides for the template.
	 * @returns true when the provider accepted the message, false when it was not sent.
	 */
	async emailVerification(
		user: IUser,
		verificationLink: string,
		verificationCode: string,
		integration: IAppIntegrationConfig
	): Promise<boolean> {
		const { email, firstName, lastName, preferredLanguage } = user;
		const name = [firstName, lastName].filter(Boolean).join(' ') || email;
		// The template lookup falls back to English when the locale has no template; the record
		// needs a concrete language too, or its template lookup matches whichever row comes first.
		const languageCode = (preferredLanguage as LanguagesEnum) || LanguagesEnum.ENGLISH;

		/**
		 * Email template email options
		 */
		const sendOptions = {
			template: EmailTemplateEnum.EMAIL_VERIFICATION,
			message: {
				to: `${email}`,
				headers: NO_LINK_TRACKING_HEADERS
			},
			locals: {
				name,
				email,
				verificationLink,
				verificationCode,
				...integration,
				locale: languageCode,
				host: env.clientBaseUrl
			}
		};
		printEmailCodeInLocalDevelopment(this.logger, 'Email verification code', email, verificationCode);
		printEmailCodeInLocalDevelopment(this.logger, 'Email verification link', email, verificationLink);

		if (isEmailOfBlockedDomain(email, DISALLOW_EMAIL_SERVER_DOMAIN)) {
			this.logger.warn(`Verification email for user ${user.id} not sent: the recipient domain is blocked.`);
			return false;
		}

		let subject: string | undefined;
		let status = EmailStatusEnum.FAILED;
		try {
			const instance = await this.emailSendService.getInstance();
			const send = await instance.send(sendOptions);

			subject = send?.originalMessage?.subject;
			status = EmailStatusEnum.SENT;
			return true;
		} catch (error) {
			this.logger.error(
				`Verification email for user ${user.id} could not be sent: ${describeEmailSendError(error)}`
			);
			return false;
		} finally {
			await this.createEmailRecord({
				templateName: sendOptions.template,
				email,
				languageCode,
				// Subject only - see the method comment.
				message: { subject },
				user,
				status
			});
		}
	}

	/**
	 * Whether the user holds a working verification link: the LATEST verification email to their
	 * current address at or after `since` was accepted by the provider.
	 *
	 * Reads the `email_sent` rows written by {@link emailVerification}, which records every attempt
	 * with status SENT or FAILED. The app must not tell anyone "we sent you a link" when no working
	 * link went out:
	 * - users created before verification existed (or whose sign-up mail was lost) have no row;
	 * - every attempt replaces the stored token and code BEFORE sending, so after a failed resend
	 *   the earlier SENT link no longer works - only the latest attempt counts;
	 * - a link sent to an address the user has since changed went to someone else's mailbox.
	 *
	 * Never throws; an unreadable history answers false, so the caller offers to send a link instead
	 * of promising one.
	 *
	 * @param userId The user the verification email was for.
	 * @param email The user's current address.
	 * @param since Oldest send that still counts (the start of the link's validity window).
	 */
	async hasSentVerificationEmail(userId: ID, email: string, since: Date): Promise<boolean> {
		try {
			const latest = await this.typeOrmEmailHistoryRepository.findOne({
				where: {
					userId,
					email,
					createdAt: MoreThanOrEqual(since),
					emailTemplate: { name: `${EmailTemplateEnum.EMAIL_VERIFICATION}/html` }
				},
				order: { createdAt: 'DESC' }
			});
			return latest?.status === EmailStatusEnum.SENT;
		} catch (error) {
			this.logger.error(
				`Could not read the verification emails of user ${userId}: ${describeEmailSendError(error)}`
			);
			return false;
		}
	}

	/**
	 * Sends a password reset request to the user via email.
	 *
	 * This method sends a password reset email to the specified user using the provided reset link.
	 * It integrates with an email service to send the email and logs the email message to a record.
	 * The function checks whether the user's email domain is allowed before proceeding with the email.
	 *
	 * @param user - The user object containing the user's information, including their email.
	 * @param resetLink - The generated password reset link that will be sent to the user's email.
	 * @param languageCode - The language code to use for the email localization.
	 * @param originUrl - Optional URL that defines the origin of the reset link. If not provided,
	 *                    it defaults to the application's client base URL.
	 * @returns {Promise<void>} - A promise that resolves once the email has been sent and the record has been created.
	 */
	async requestPassword(
		user: IUser,
		resetLink: string,
		languageCode: LanguagesEnum,
		originUrl?: string
	): Promise<void> {
		const { email, name, tenant } = user;
		const integration = { ...env.appIntegrationConfig }; // Clone app integration config

		// Prepare email sending options
		const sendOptions = {
			template: EmailTemplateEnum.PASSWORD_RESET,
			message: { to: email, headers: NO_LINK_TRACKING_HEADERS },
			locals: {
				...integration,
				userName: name,
				tenantName: tenant?.name, // Tenant is optional
				locale: languageCode,
				generatedUrl: resetLink,
				host: this.emailBaseUrl(originUrl)
			}
		};

		const body = {
			templateName: sendOptions.template,
			email,
			languageCode,
			message: ''
		};
		printEmailCodeInLocalDevelopment(this.logger, 'Password reset link', email, resetLink);

		// Check if the email domain is disallowed
		if (isEmailOfBlockedDomain(email, DISALLOW_EMAIL_SERVER_DOMAIN)) {
			return;
		}

		try {
			// Retrieve the email service instance and send the email
			const instance = await this.emailSendService.getInstance();
			const send = await instance.send(sendOptions);

			body.message = this.withoutCredentials(send.originalMessage);
		} catch (error) {
			this.logger.error(`Password reset email could not be sent: ${describeEmailSendError(error)}`);
		} finally {
			// Create an email record
			await this.createEmailRecord(body);
		}
	}

	/**
	 * Sends a multi-tenant password reset email to a user across multiple tenants.
	 *
	 * @param email The email of the user.
	 * @param tenants Array of tenants and user details with reset links.
	 * @param languageCode The language code for localization.
	 * @param originUrl The origin URL to be used for generating reset links.
	 */
	async multiTenantResetPassword(
		email: string,
		tenants: { resetLink: string; tenant?: ITenant; user: IUser }[],
		languageCode: LanguagesEnum,
		originUrl: string
	) {
		const integration = { ...env.appIntegrationConfig }; // Clone app integration config

		// Iterate over each tenant and user, constructing email items
		const items = tenants.map(({ resetLink, tenant, user }) => ({
			tenantName: tenant?.name ?? 'Not Created', // If tenant is missing, use 'Not Created' or 'Not Yet'
			userName: user.name, //
			resetLink,
			tenantId: tenant?.id ?? RequestContext.currentTenantId() // Fallback to current tenant ID if tenant is not available
		}));

		// Prepare email sending options
		const sendOptions = {
			template: EmailTemplateEnum.MULTI_TENANT_PASSWORD_RESET,
			message: { to: email, headers: NO_LINK_TRACKING_HEADERS },
			locals: {
				...integration,
				locale: languageCode,
				host: this.emailBaseUrl(originUrl),
				items
			}
		};

		// Prepare email record body
		const body = {
			templateName: sendOptions.template,
			email: sendOptions.message.to,
			languageCode,
			message: ''
		};
		for (const { tenantName, resetLink } of items) {
			const label = `Password reset link (${tenantName})`;
			printEmailCodeInLocalDevelopment(this.logger, label, email, resetLink);
		}

		// Return early if the email domain is disallowed
		if (isEmailOfBlockedDomain(email, DISALLOW_EMAIL_SERVER_DOMAIN)) {
			return;
		}

		try {
			// Retrieve the email service instance and send the email
			const instance = await this.emailSendService.getInstance();
			const send = await instance.send(sendOptions);

			body.message = this.withoutCredentials(send.originalMessage);
		} catch (error) {
			this.logger.error(`Multi-tenant password reset email could not be sent: ${describeEmailSendError(error)}`);
		} finally {
			await this.createEmailRecord(body);
		}
	}

	/**
	 *
	 * @param email
	 * @param languageCode
	 * @param organizationId
	 * @param originUrl
	 */
	async sendAppointmentMail(email: string, languageCode: LanguagesEnum, organizationId?: string, originUrl?: string) {
		let organization: Organization;
		if (organizationId) {
			organization = await this.typeOrmOrganizationRepository.findOneBy({
				id: organizationId
			});
		}
		const tenantId = organization ? organization.tenantId : RequestContext.currentTenantId();
		const sendOptions = {
			template: 'email-appointment',
			message: {
				to: email
			},
			locals: {
				locale: languageCode,
				email: email,
				host: this.emailBaseUrl(originUrl),
				organizationId: organizationId || IsNull(),
				tenantId: tenantId || IsNull()
			}
		};
		const body = {
			templateName: sendOptions.template,
			email: sendOptions.message.to,
			languageCode,
			organization,
			message: ''
		};
		const match = isEmailOfBlockedDomain(body.email, DISALLOW_EMAIL_SERVER_DOMAIN);
		if (!match) {
			try {
				const instance = await this.emailSendService.getEmailInstance({ organizationId, tenantId });
				const send = await instance.send(sendOptions);

				body['message'] = send.originalMessage;
			} catch (error) {
				this.logger.error(`Appointment email could not be sent: ${describeEmailSendError(error)}`);
			} finally {
				await this.createEmailRecord(body);
			}
		}
	}

	/**
	 *
	 * @param email
	 * @param timesheet
	 */
	async setTimesheetAction(email: string, timesheet: ITimesheet) {
		const languageCode = RequestContext.getLanguageCode();
		const organizationId = timesheet.employee.organizationId;
		const organization = await this.typeOrmOrganizationRepository.findOneBy({
			id: timesheet.employee.organizationId
		});
		const tenantId = organization ? organization.tenantId : RequestContext.currentTenantId();
		const sendOptions = {
			template: EmailTemplateEnum.TIME_SHEET_ACTION,
			message: {
				to: email
			},
			locals: {
				locale: languageCode,
				email: email,
				host: env.clientBaseUrl,
				timesheet: timesheet,
				timesheet_action: timesheet.status,
				organizationId,
				tenantId
			}
		};
		const body = {
			templateName: sendOptions.template,
			email: email,
			languageCode,
			message: '',
			organization,
			user: timesheet.employee.user
		};
		const match = isEmailOfBlockedDomain(body.email, DISALLOW_EMAIL_SERVER_DOMAIN);
		if (!match) {
			try {
				const instance = await this.emailSendService.getEmailInstance({ organizationId, tenantId });
				const send = await instance.send(sendOptions);

				body['message'] = send.originalMessage;
			} catch (error) {
				this.logger.error(`Timesheet action email could not be sent: ${describeEmailSendError(error)}`);
			} finally {
				await this.createEmailRecord(body);
			}
		}
	}

	/**
	 *
	 * @param email
	 * @param timesheet
	 */
	async timesheetSubmit(email: string, timesheet: ITimesheet) {
		const languageCode = RequestContext.getLanguageCode();
		const organizationId = timesheet.employee.organizationId;
		const organization = await this.typeOrmOrganizationRepository.findOneBy({
			id: timesheet.employee.organizationId
		});
		const tenantId = organization ? organization.tenantId : RequestContext.currentTenantId();
		const sendOptions = {
			template: EmailTemplateEnum.TIME_SHEET_SUBMIT,
			message: {
				to: email
			},
			locals: {
				locale: languageCode,
				email: email,
				host: env.clientBaseUrl,
				timesheet: timesheet,
				timesheet_action: timesheet.status,
				organizationId,
				tenantId
			}
		};

		const body = {
			templateName: sendOptions.template,
			email: email,
			languageCode,
			message: '',
			organization,
			user: timesheet.employee.user
		};
		const match = isEmailOfBlockedDomain(body.email, DISALLOW_EMAIL_SERVER_DOMAIN);
		if (!match) {
			try {
				const instance = await this.emailSendService.getEmailInstance({ organizationId, tenantId });
				const send = await this.sendKeepingRetry(instance, sendOptions, body, { organizationId, tenantId });

				body['message'] = send.originalMessage;
			} catch (error) {
				this.logger.error(`Timesheet submission email could not be sent: ${describeEmailSendError(error)}`);
			} finally {
				await this.createEmailRecord(body);
			}
		}
	}

	/**
	 * Sends a magic login code to the user's email for password-less authentication.
	 *
	 * @param email - User's email address.
	 * @param magicCode - Generated magic code for login.
	 * @param magicLink - Link for password-less authentication.
	 * @param locale - Language/locale for email content.
	 * @param integration - App integration configuration.
	 * @param expireMinutes - Number of minutes until the magic code expires.
	 * @returns {Promise<void>} - A promise indicating the completion of the operation.
	 */
	async sendMagicLoginCode({
		email,
		magicCode,
		magicLink,
		locale,
		integration
	}: {
		email: IUser['email'];
		magicCode: IUser['code'];
		magicLink: IAppIntegrationConfig['appMagicSignUrl'];
		locale: LanguagesEnum;
		integration: IAppIntegrationConfig;
	}): Promise<void> {
		/** */
		const sendOptions = {
			template: EmailTemplateEnum.PASSWORD_LESS_AUTHENTICATION,
			message: {
				to: `${email}`,
				headers: NO_LINK_TRACKING_HEADERS
			},
			locals: {
				locale,
				email,
				magicCode,
				magicLink,
				...this.withAllowedLinks(integration, EmailTemplateEnum.PASSWORD_LESS_AUTHENTICATION)
			}
		};

		/** */
		const body = {
			templateName: sendOptions.template,
			email: sendOptions.message.to,
			languageCode: locale,
			message: ''
		};
		printEmailCodeInLocalDevelopment(this.logger, 'Sign-in code', email, magicCode);
		printEmailCodeInLocalDevelopment(this.logger, 'Sign-in link', email, magicLink);

		const match = isEmailOfBlockedDomain(body.email, DISALLOW_EMAIL_SERVER_DOMAIN);

		// Check if the email domain is disallowed
		if (!match) {
			try {
				// Get the email sending service instance (tenant-scoped with fallback to the default transporter)
				const instance = await this.emailSendService.getEmailInstance({
					tenantId: RequestContext.currentTenantId()
				});
				// Send the email
				const send = await instance.send(sendOptions);
				body['message'] = this.withoutCredentials(send.originalMessage);
			} catch (error) {
				this.logger.error(`Magic login code email could not be sent: ${describeEmailSendError(error)}`);
			} finally {
				await this.createEmailRecord(body);
			}
		}
	}

	/**
	 * Email Reset
	 *
	 * @param user
	 * @param languageCode
	 */
	async emailReset(user: IUser, languageCode: LanguagesEnum, verificationCode: string, organization: IOrganization) {
		const integration = Object.assign({}, env.appIntegrationConfig);

		const sendOptions = {
			template: EmailTemplateEnum.EMAIL_RESET,
			message: {
				to: `${user.email}`
			},
			locals: {
				...integration,
				locale: languageCode,
				email: user.email,
				host: env.clientBaseUrl,
				verificationCode,
				name: user.name
			}
		};
		const body = {
			templateName: sendOptions.template,
			email: sendOptions.message.to,
			languageCode,
			message: '',
			user: user,
			organization
		};
		printEmailCodeInLocalDevelopment(this.logger, 'Email change code', user.email, verificationCode);

		const match = isEmailOfBlockedDomain(body.email, DISALLOW_EMAIL_SERVER_DOMAIN);
		if (!match) {
			try {
				const { id: organizationId, tenantId } = organization;

				const instance = await this.emailSendService.getEmailInstance({ organizationId, tenantId });
				const send = await instance.send(sendOptions);

				body['message'] = this.withoutCredentials(send.originalMessage);
			} catch (error) {
				this.logger.error(`Email reset code could not be sent: ${describeEmailSendError(error)}`);
			} finally {
				await this.createEmailRecord(body);
			}
		}
	}

	/**
	 * Organization team join request email
	 *
	 * @param email
	 * @param code
	 * @param languageCode
	 * @param organization
	 */
	async organizationTeamJoinRequest(
		organizationTeam: IOrganizationTeam,
		organizationTeamJoinRequest: IOrganizationTeamJoinRequest,
		languageCode: LanguagesEnum,
		organization: IOrganization,
		integration?: IAppIntegrationConfig
	) {
		/**
		 * Override the default config by merging in the provided values.
		 *
		 */
		deepMerge(integration, env.appIntegrationConfig);

		const sendOptions = {
			template: EmailTemplateEnum.ORGANIZATION_TEAM_JOIN_REQUEST,
			message: {
				to: `${organizationTeamJoinRequest.email}`
			},
			locals: {
				locale: languageCode,
				host: env.clientBaseUrl,
				...organizationTeam,
				...organizationTeamJoinRequest,
				...this.withAllowedLinks(integration, EmailTemplateEnum.ORGANIZATION_TEAM_JOIN_REQUEST)
			}
		};
		const body = {
			templateName: sendOptions.template,
			email: sendOptions.message.to,
			languageCode,
			message: '',
			organization
		};
		printEmailCodeInLocalDevelopment(
			this.logger,
			'Team join request code',
			organizationTeamJoinRequest.email,
			organizationTeamJoinRequest.code
		);
		const match = isEmailOfBlockedDomain(body.email, DISALLOW_EMAIL_SERVER_DOMAIN);
		if (!match) {
			try {
				const instance = await this.emailSendService.getInstance();
				const send = await instance.send(sendOptions);

				body['message'] = send.originalMessage;
			} catch (error) {
				this.logger.error(`Team join request email could not be sent: ${describeEmailSendError(error)}`);
			} finally {
				await this.createEmailRecord(body);
			}
		}
	}

	/**
	 *
	 * @param languageCode
	 * @param email
	 * @param candidateName
	 * @param organization
	 * @param originUrl
	 */
	async sendRejectionEmail(
		languageCode: LanguagesEnum,
		email: string,
		candidateName: string,
		organization: IOrganization,
		originUrl: string
	) {
		const tenantId = RequestContext.currentTenantId();
		const { id: organizationId, name: organizationName } = organization;
		const clientBaseUrl = this.emailBaseUrl(originUrl);

		const sendOptions = {
			template: EmailTemplateEnum.REJECT_CANDIDATE,
			message: {
				to: email
			},
			locals: {
				locale: languageCode,
				host: clientBaseUrl,
				candidateName,
				organizationName,
				tenantId,
				organizationId
			}
		};

		const body = {
			templateName: sendOptions.template,
			email: sendOptions.message.to,
			languageCode,
			organization,
			message: ''
		};

		const isEmailBlocked = isEmailOfBlockedDomain(body.email, DISALLOW_EMAIL_SERVER_DOMAIN);
		if (!isEmailBlocked) {
			try {
				const instance = await this.emailSendService.getEmailInstance({ organizationId, tenantId });
				const sendResult = await instance.send(sendOptions);

				body.message = sendResult.originalMessage;
			} catch (error) {
				this.logger.error(`Candidate rejection email could not be sent: ${describeEmailSendError(error)}`);
				throw new BadRequestException(
					`Error while sending rejection email to ${candidateName}: ${error?.message}`
				);
			} finally {
				await this.createEmailRecord(body);
			}
		}
	}

	/**
	 * Resend an email based on the provided email history ID, input details, and language code.
	 *
	 * @param id - The unique identifier of the email history record.
	 * @param input - The input object containing organization and tenant details for resending the email.
	 * @param languageCode - The language code used for localizing email content (if applicable).
	 * @returns A promise that resolves to the updated email history record.
	 */
	async resendEmail(id: ID, input: IResendEmailInput, languageCode: LanguagesEnum): Promise<IEmailHistory> {
		// The tenant comes from the authenticated request, never from the body: this is a raw
		// repository lookup (no TenantAwareCrudService scoping), and a missing/null body tenantId
		// would otherwise drop the tenant predicate entirely (GHSA-44pv-34gx-q9p4 class).
		const tenantId = RequestContext.currentTenantId();
		const { organizationId } = input;

		// Fetch the email history record with its associated email template and organization.
		const emailHistory = await this.typeOrmEmailHistoryRepository.findOne({
			where: { id, tenantId, ...(organizationId ? { organizationId } : {}) },
			relations: { emailTemplate: true, organization: true }
		});

		// Throw an exception if the email history record is not found.
		if (!emailHistory) {
			throw new NotFoundException('Email History does not exist');
		}

		// Extract organization and email details.
		const { organization } = emailHistory;
		const email = emailHistory.email;

		// Construct email send options.
		const sendOptions = {
			template: emailHistory.emailTemplate.name,
			message: {
				to: email,
				subject: emailHistory.name,
				html: emailHistory.content
			}
		};

		// Check if the recipient email is blocked based on domain restrictions.
		const isEmailBlocked = isEmailOfBlockedDomain(sendOptions.message.to, DISALLOW_EMAIL_SERVER_DOMAIN);
		if (isEmailBlocked) {
			throw new BadRequestException(`Email address ${sendOptions.message.to} is blocked by domain restrictions.`);
		}

		// A resend by hand never goes while an automatic retry of the same email is going out: the sweep that claimed it
		// holds no lock while it reads the mail settings and sends, and marks the row until it writes how that went
		// (`email-retry.service.ts`).
		const inFlightUntil = emailRetryInFlightUntil(emailHistory, new Date());
		if (inFlightUntil) {
			throw new ConflictException(
				'An automatic retry of this email is going out; it can be re-sent by hand once it is over ' +
					`(at the latest from ${inFlightUntil.toISOString()}).`
			);
		}

		// A resend by hand takes the email out of the automatic retries before it goes, so the retry sweep can no
		// longer claim it and send it as well; the save below then writes no stale retry time back either. The write
		// holds only while no sweep has claimed the email since it was read (a claim moves `retryCount` on and clears
		// `nextRetryAt`): a sweep that got there first sends it, and this resend does not.
		if (emailHistory.nextRetryAt) {
			const taken = await this.typeOrmEmailHistoryRepository.update(
				{
					id: emailHistory.id,
					status: emailHistory.status ?? IsNull(),
					retryCount: Number.isInteger(emailHistory.retryCount) ? emailHistory.retryCount : IsNull(),
					nextRetryAt: Not(IsNull())
				} as FindOptionsWhere<EmailHistory>,
				{ nextRetryAt: null }
			);
			if (readAffectedRows(taken) !== 1) {
				throw new ConflictException(
					'An automatic retry of this email has just started; it can be re-sent by hand once it is over.'
				);
			}
			emailHistory.nextRetryAt = null;
		}

		try {
			// Retrieve the email instance for the organization and tenant.
			const instance = await this.emailSendService.getEmailInstance({
				organizationId: organization.id,
				tenantId: emailHistory.tenantId
			});

			// Attempt to send the email.
			await instance.send(sendOptions);

			// Update the email history status to SENT.
			emailHistory.status = EmailStatusEnum.SENT;
			return await this.typeOrmEmailHistoryRepository.save(emailHistory);
		} catch (error) {
			this.logger.error(`Email history ${id} could not be re-sent: ${describeEmailSendError(error)}`);

			// Update the email history status to FAILED and save.
			emailHistory.status = EmailStatusEnum.FAILED;
			await this.typeOrmEmailHistoryRepository.save(emailHistory);

			// Propagate the error wrapped in a BadRequestException.
			throw new BadRequestException(`Error while re-sending mail: ${error?.message}`);
		}
	}

	/**
	 * What the history keeps of an email whose body carries a live link or code: its subject, as for the verification
	 * email. `email_sent` content is readable, and re-sendable, from the tenant's email history.
	 *
	 * @param message The message the provider accepted.
	 */
	private withoutCredentials(message: any): any {
		return { subject: message?.subject };
	}

	/**
	 * Record an attempted send in `email_sent`.
	 *
	 * `status` is taken from the caller when given. Otherwise it is inferred: every sender in this
	 * service stores the provider's `originalMessage` (an object) on success only and leaves the
	 * initial `''` on failure, so an object means SENT and anything else FAILED. Rows written before
	 * this change have a NULL status.
	 *
	 * The template lookup falls back to English, matching the renderer: a locale with no template of
	 * its own is sent in English, and `emailTemplateId` is NOT NULL, so without the fallback the row
	 * could not be saved at all.
	 *
	 * Never throws. It runs in the senders' `finally` blocks, where an exception would replace the
	 * send's own outcome - a delivered email reported as a 500, or the real send error hidden behind
	 * a bookkeeping one.
	 *
	 * A failed send that left a `retry` (see {@link sendKeepingRetry}) is filed with the message it
	 * rendered and its first automatic retry due ({@link scheduleRetry}); every other row is written
	 * exactly as before.
	 */
	private async createEmailRecord(createEmailOptions: {
		templateName: string;
		email: string;
		languageCode: LanguagesEnum;
		message: any;
		organization?: IOrganization;
		user?: IUser;
		status?: EmailStatusEnum;
		retry?: IEmailRetryDraft;
	}): Promise<IEmailHistory | null> {
		const { templateName: template, email, languageCode, message, organization, user } = createEmailOptions;
		try {
			const emailEntity = new EmailHistory();
			const tenantId = organization ? organization.tenantId : RequestContext.currentTenantId();
			const status =
				createEmailOptions.status ??
				(message && typeof message === 'object' ? EmailStatusEnum.SENT : EmailStatusEnum.FAILED);

			let emailTemplate = await this.typeOrmEmailTemplateRepository.findOneBy({
				name: template + '/html',
				languageCode: languageCode || LanguagesEnum.ENGLISH
			});
			if (!emailTemplate && languageCode !== LanguagesEnum.ENGLISH) {
				emailTemplate = await this.typeOrmEmailTemplateRepository.findOneBy({
					name: template + '/html',
					languageCode: LanguagesEnum.ENGLISH
				});
			}

			emailEntity.name = message?.subject;
			emailEntity.email = email;
			emailEntity.content = message?.html;
			emailEntity.status = status;
			emailEntity.emailTemplate = emailTemplate;
			emailEntity.tenantId = tenantId;
			emailEntity.organizationId = organization ? organization.id : null;
			if (user) {
				emailEntity.user = user;
			}
			const retry =
				status === EmailStatusEnum.FAILED ? this.scheduleRetry(emailEntity, createEmailOptions.retry) : false;
			const saved = await this.typeOrmEmailHistoryRepository.save(emailEntity);
			if (retry) {
				this.logger.warn(
					`The "${template}" email ${saved.id} failed (${emailEntity.lastErrorCode}); automatic retry 1 of ${
						EMAIL_RETRY_MAX_ATTEMPTS - 1
					} is due at ${emailEntity.nextRetryAt.toISOString()}.`
				);
			}
			return saved;
		} catch (error) {
			this.logger.error(
				`Could not record the "${template}" email in email_sent: ${describeEmailSendError(error)}`
			);
			return null;
		}
	}

	/**
	 * Sets a failed email's first automatic retry on the row about to be filed, when its send left a retry
	 * ({@link sendKeepingRetry}), retries are still on, and the row names the organization and tenant whose mail
	 * settings the send went through: the retry goes through the row's, so a row that names others is not retried.
	 *
	 * The row then keeps the subject and the HTML the send rendered (a failed row keeps neither otherwise), with
	 * `retryCount` 0, `nextRetryAt` the first backoff from now and `lastErrorCode` the failure's code.
	 *
	 * @param row The row about to be filed.
	 * @param retry What the failed send left, if anything.
	 * @returns Whether a retry was scheduled.
	 */
	private scheduleRetry(row: EmailHistory, retry: IEmailRetryDraft | undefined): boolean {
		if (!retry || !isEmailRetryEnabled()) {
			return false;
		}
		if (
			(retry.tenantId ?? null) !== (row.tenantId ?? null) ||
			(retry.organizationId ?? null) !== (row.organizationId ?? null)
		) {
			return false;
		}
		const now = new Date();
		row.name = retry.subject;
		row.content = retry.html;
		row.retryCount = 0;
		row.nextRetryAt = emailRetryDueAt(0, now);
		row.lastErrorCode = retry.errorCode;
		return !!row.nextRetryAt;
	}

	/**
	 * Sends an email through `instance` exactly as `instance.send(sendOptions)` does, and when the send fails before
	 * the server accepted the message, leaves on `body.retry` what its automatic retry needs (see
	 * `email-retry.policy.ts`).
	 *
	 * Only for a template the retry may send (`EMAIL_RETRY_TEMPLATES`), while retries are on, on nodemailer's SMTP
	 * transport; anything else is `instance.send(sendOptions)` and nothing more.
	 *
	 * The message kept is the one email-templates hands the transport, captured on its way there, so a retry sends
	 * what this attempt rendered rather than a second rendering (the renderer reads the tenant's templates and checks
	 * its mail server, either of which may answer differently by then). The capture is a wrapper set on this
	 * instance's own configuration for the length of the call: it hands the message on unchanged and returns what the
	 * transport returns, and the transport itself is never modified (`getEmailInstance` builds the instance and its
	 * configuration for this one call). A send that goes through is therefore exactly what it was without it.
	 *
	 * The error is thrown on unchanged either way, so the sender logs and files it as it always did. What a retry
	 * needs, and when a failure leaves none, is {@link retryDraftOf}'s.
	 *
	 * @param instance The `Email` instance `getEmailInstance` returned for this send.
	 * @param sendOptions The template, the message (`to`) and the locals.
	 * @param body The record the sender files in `finally`; gets `retry` when a retry is possible.
	 * @param scope The organization and tenant `getEmailInstance` was asked for.
	 * @returns What `instance.send` returned.
	 */
	private async sendKeepingRetry(
		instance: IRetryableEmailInstance,
		sendOptions: { template: string; message: Record<string, any>; locals?: Record<string, any> },
		body: { retry?: IEmailRetryDraft; [field: string]: unknown },
		scope: { organizationId?: ID | null; tenantId?: ID | null }
	): Promise<any> {
		const transport = smtpTransportOf(instance);
		if (!transport || !isEmailRetryEnabled() || !isEmailRetryTemplate(sendOptions.template)) {
			return instance.send(sendOptions);
		}

		// `smtpTransportOf` found the mailer at `config.transport`, so the configuration is there.
		const config = (instance as unknown as { config: { transport: unknown } }).config;
		const capture: { message?: Record<string, unknown> } = {};
		config.transport = {
			transporter: transport.transporter,
			sendMail: (message: Record<string, unknown>) => {
				capture.message = message;
				return transport.sendMail(message);
			}
		};
		try {
			return await instance.send(sendOptions);
		} catch (error) {
			const retry = await this.retryDraftOf(instance, capture.message, error, scope);
			if (retry) {
				body.retry = retry;
			}
			throw error;
		} finally {
			config.transport = transport;
		}
	}

	/**
	 * What the automatic retry of a failed send needs, or nothing when there is to be none.
	 *
	 * None unless the failure came before the server accepted the message (`classifyEmailSendError`), the message
	 * reached the transport (it was rendered), and a retry would send it as it was. The retry sends only what the row
	 * keeps, the recipient, the subject and the HTML, through the row's mail settings, so:
	 *
	 * - the message may carry no other field (`isReproducibleEmailMessage`): no header, cc, bcc, reply-to, sender of
	 *   its own or attachment, which the retry would drop;
	 * - its text part must be the one email-templates derives from the HTML, which is what the retry's send makes: this
	 *   instance's own `renderAll` is asked what it makes of the kept fields, and anything that differs (a text part a
	 *   template rendered, a subject prefix) means no retry;
	 * - the sender is the mail settings' own and is resolved again on the retry: the same unless the tenant changes its
	 *   mail settings in between, and then the retry goes out as the settings in force say, as a resend by hand does.
	 *
	 * Never throws; a check that cannot be made answers no retry.
	 */
	private async retryDraftOf(
		instance: IRetryableEmailInstance,
		handedOver: Record<string, unknown> | undefined,
		error: unknown,
		scope: { organizationId?: ID | null; tenantId?: ID | null }
	): Promise<IEmailRetryDraft | undefined> {
		try {
			const defaultFrom = (instance as { config?: { message?: { from?: unknown } } }).config?.message?.from;
			// `isReproducibleEmailMessage` also answers no for a message that never reached the transport.
			if (
				!classifyEmailSendError(error).retry ||
				!isReproducibleEmailMessage(handedOver, defaultFrom) ||
				typeof instance.renderAll !== 'function'
			) {
				return undefined;
			}
			const { to, subject, html, text } = handedOver as {
				to: string;
				subject: string;
				html: string;
				text?: unknown;
			};
			const again = await instance.renderAll('', {}, { to, subject, html });
			const textOf = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
			if (again?.subject !== subject || again?.html !== html || textOf(again?.text) !== textOf(text)) {
				return undefined;
			}
			return {
				subject,
				html,
				errorCode: emailSendErrorCode(error),
				organizationId: scope.organizationId ?? null,
				tenantId: scope.tenantId ?? null
			};
		} catch {
			return undefined;
		}
	}

	// tested e-mail send functionality
	private async nodemailerSendEmail(user: IUser, url: string) {
		const testAccount = await nodemailer.createTestAccount();
		const transporter = nodemailer.createTransport({
			host: 'smtp.ethereal.email',
			port: 587,
			secure: false, // true for 465, false for other ports
			auth: {
				user: testAccount.user,
				pass: testAccount.pass
			}
		});
		// Gmail example:
		// const transporter = nodemailer.createTransport({
		// 	service: 'gmail',
		// 	auth: {
		// 		user: 'user@gmail.com',
		// 		pass: 'password'
		// 	}
		// });
		const info = await transporter.sendMail({
			from: 'Gauzy',
			to: user.email,
			subject: 'Forgotten Password',
			text: 'Forgot Password',
			html:
				'Hello! <br><br> We received a password change request.<br><br>If you requested to reset your password<br><br>' +
				'<a href=' +
				url +
				'>Click here</a>'
		});

		console.log('Message sent: %s', info.messageId);
		console.log('Preview URL: %s', nodemailer.getTestMessageUrl(info));
	}

	/**
	 * Sends the "confirm the deletion of your account" email.
	 *
	 * The link carries a single-use deletion token in its fragment, so the email is sent with link tracking
	 * off and, unlike the other emails, is NOT copied into `email_history`: that table keeps the rendered
	 * message, which would put a live deletion token in the database.
	 *
	 * @param input.email The address the request was made for.
	 * @param input.deletionLink The confirmation page with the token in its fragment.
	 * @param input.expiresInMinutes How long the link stays valid, for the email text.
	 * @param input.locale The recipient's language.
	 * @param input.integration The branding the email is rendered with (links already checked by the caller).
	 */
	async sendAccountDeletionLink({
		email,
		deletionLink,
		expiresInMinutes,
		locale,
		integration
	}: {
		email: string;
		deletionLink: string;
		expiresInMinutes: number;
		locale: LanguagesEnum;
		integration: IAppIntegrationConfig;
	}): Promise<void> {
		printEmailCodeInLocalDevelopment(this.logger, 'Account deletion link', email, deletionLink);
		await this.sendAccountDeletionEmail(EmailTemplateEnum.ACCOUNT_DELETION_REQUEST, email, {
			locale,
			email,
			deletionLink,
			expiresInMinutes,
			...this.withAllowedLinks(integration, EmailTemplateEnum.ACCOUNT_DELETION_REQUEST)
		});
	}

	/**
	 * Sends the "your account has been deleted" email once a deletion went through.
	 *
	 * @param input.email The address whose accounts were deleted.
	 * @param input.accounts How many accounts (one per workspace) were deleted.
	 * @param input.workspacesDeleted How many of those workspaces were deleted entirely.
	 * @param input.allAccounts Whether every account of the address went (emailed link) or one (in the app).
	 * @param input.workspace The workspace of that one account.
	 * @param input.locale The recipient's language.
	 * @param input.integration The branding the email is rendered with.
	 */
	async sendAccountDeletionCompleted({
		email,
		accounts,
		workspacesDeleted,
		allAccounts,
		workspace,
		locale,
		integration
	}: {
		email: string;
		accounts: number;
		workspacesDeleted: number;
		/** True for the emailed link (every account of the address); false for one account deleted in the app. */
		allAccounts: boolean;
		/** The workspace of that one account. */
		workspace?: string;
		locale: LanguagesEnum;
		integration: IAppIntegrationConfig;
	}): Promise<void> {
		await this.sendAccountDeletionEmail(EmailTemplateEnum.ACCOUNT_DELETION_COMPLETED, email, {
			locale,
			email,
			accounts,
			workspacesDeleted,
			allAccounts,
			multipleAccounts: accounts > 1,
			workspace,
			...this.withAllowedLinks(integration, EmailTemplateEnum.ACCOUNT_DELETION_COMPLETED)
		});
	}

	/**
	 * Sends one of the account deletion emails through the deployment's default transporter (the
	 * accounts may belong to several tenants, or none any more, so no tenant SMTP applies). Never
	 * throws and never records the message in `email_history`; failures are logged without the address.
	 */
	private async sendAccountDeletionEmail(
		template: EmailTemplateEnum,
		email: string,
		locals: Record<string, unknown>
	): Promise<void> {
		if (isEmailOfBlockedDomain(email, DISALLOW_EMAIL_SERVER_DOMAIN)) {
			return;
		}
		try {
			const instance = await this.emailSendService.getEmailInstance({ tenantId: null });
			await instance.send({
				template,
				message: { to: email, headers: NO_LINK_TRACKING_HEADERS },
				locals
			});
		} catch (error) {
			this.logger.error(`The "${template}" email could not be sent: ${describeEmailSendError(error)}`);
		}
	}
}
