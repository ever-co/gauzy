import { Injectable } from '@nestjs/common';
import { IBusinessDocumentTypeRegistration } from '@gauzy/contracts';
import { registrationProblems } from './registration.validator';

/**
 * The document types of this process: one registration, with its adapter, per type a feature owns.
 *
 * An owner registers from a provider's start-up hook, before the first request. A registration the engine could not work
 * with is refused there, so a wrong declaration stops the application from starting and never a user's request.
 * Registering a type changes nothing for a tenant: what the engine does with it is behind `FEATURE_BUSINESS_DOCUMENTS`.
 */
@Injectable()
export class BusinessDocumentTypeRegistry {
	private readonly registrations = new Map<string, IBusinessDocumentTypeRegistration>();

	/**
	 * Registers a document type.
	 *
	 * @param registration What the owner declares, with its adapter.
	 * @throws Error naming the type, its owner and every reason, when the registration is incomplete, names something the
	 *   engine does not know, or reuses the key of a registered type.
	 */
	register(registration: IBusinessDocumentTypeRegistration): void {
		if (!registration) {
			throw new Error('A document type cannot be registered: the registration is missing.');
		}
		const problems = registrationProblems(registration);
		if (problems.length > 0) {
			throw new Error(
				`The document type "${String(registration.type)}" of ${String(registration.owner)} cannot be registered: ${problems.join('; ')}.`
			);
		}

		const registered = this.registrations.get(registration.type);
		if (registered) {
			throw new Error(
				`The document type "${registration.type}" of ${registration.owner} cannot be registered: ${registered.owner} already registered that key.`
			);
		}

		this.registrations.set(registration.type, registration);
	}

	/**
	 * The registration of a type.
	 *
	 * @param type The type key.
	 * @returns The registration, or `undefined` when no loaded feature owns the type.
	 */
	get(type: string): IBusinessDocumentTypeRegistration | undefined {
		return this.registrations.get(type);
	}

	/** Every registered type, in registration order. */
	list(): IBusinessDocumentTypeRegistration[] {
		return [...this.registrations.values()];
	}

	/** Whether a loaded feature owns a type. */
	has(type: string): boolean {
		return this.registrations.has(type);
	}
}
