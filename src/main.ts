/**
 * k9o-aws-ses: install is not handled here.
 *
 * No extension holds a vendor credential, at install, at rest or at use. The
 * AWS access key pair is to be bound by the operator in the platform, which
 * signs SES requests (SigV4) inside its own boundary and attaches the
 * credential to outbound calls; the authenticated-send verb is not
 * extension-callable yet. Until it is, install refuses rather than store
 * secrets, and sendEmail (outbound.ts) refuses for the same reason.
 *
 * Nothing credential-bearing remains in this package.
 */

import { AwsSesErrorCode, ExtensionError } from "./error.ts";

/** Why every credential-handling entry point refuses. */
export const RETIRED_MESSAGE =
  "Amazon SES install is retired until the platform's credential service is available. An extension may not hold an AWS access key pair, so request signing and authenticated send must run in the platform, which does not offer them yet (ruling 2026-10-10).";

// Outbound operation and seam (behind the authenticated-send seam; refuse by default).
export {
  sendEmail,
  refusingSender,
  AWS_SES_ROLE,
  SEND_EMAIL_PATH,
  sesOrigin,
  type SendEmailOptions,
  type EmailResult,
  type AuthenticatedSender,
  type SenderRequest,
  type SenderResponse,
} from "./outbound.ts";

/** Retired: refuses. See RETIRED_MESSAGE. */
export async function install(..._args: unknown[]): Promise<never> {
  throw new ExtensionError(AwsSesErrorCode.CREDENTIAL_BROKER_UNAVAILABLE, RETIRED_MESSAGE);
}

/** Retired: nothing is held, so there is nothing to clear. */
export function uninstall(): void {}

export { createRouteSender, type RouteSenderContext } from "./route-sender.ts";
