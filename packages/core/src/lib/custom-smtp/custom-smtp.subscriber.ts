import { EventSubscriber } from 'typeorm';
import { WrapSecrets } from './../core/decorators';
import { BaseEntityEventSubscriber } from '../core/entities/subscribers/base-entity-event.subscriber';
import { MultiOrmEntityManager } from '../core/entities/subscribers/entity-event-subscriber.types';
import { CustomSmtp } from './custom-smtp.entity';

/** A write of one of these holds the configuration to a public mail server. */
const HOLDING_PROPERTIES = ['host', 'port', 'isPublicHostOnly'];

@EventSubscriber()
export class CustomSmtpSubscriber extends BaseEntityEventSubscriber<CustomSmtp> {
	/**
	 * Indicates that this subscriber only listen to CustomSmtp events.
	 */
	listenTo() {
		return CustomSmtp;
	}

	/** Any new configuration is held to a public mail server, an imported one too. */
	async beforeEntityCreate(entity: CustomSmtp): Promise<void> {
		entity.isPublicHostOnly = true;
	}

	/** One whose server changes is held to it as well, and none is ever released from it. */
	async beforeEntityUpdate(
		entity: CustomSmtp,
		_em?: MultiOrmEntityManager,
		changedProperties: string[] = Object.keys(entity)
	): Promise<void> {
		if (changedProperties.some((property) => HOLDING_PROPERTIES.includes(property))) {
			entity.isPublicHostOnly = true;
		}
	}

	/**
	 * Processes a CustomSmtp entity after it's loaded.
	 * This function sets the entity's secretKey and secretPassword based on its username and password, if they are present.
	 *
	 * @param entity The CustomSmtp entity that has been loaded.
	 */
	async afterEntityLoad(entity: CustomSmtp): Promise<void> {
		try {
			if (Object.prototype.hasOwnProperty.call(entity, 'username')) {
				entity.secretKey = entity.username;
			}
			if (Object.prototype.hasOwnProperty.call(entity, 'password')) {
				entity.secretPassword = entity.password;
			}
			WrapSecrets(entity, entity); // Assuming wrapSecrets is a function to securely handle secrets.
		} catch (error) {
			console.error('CustomSmtpSubscriber: Error during the afterEntityLoad process:', error);
		}
	}
}
