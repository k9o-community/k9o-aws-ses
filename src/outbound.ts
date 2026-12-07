/**
 * k9o-aws-ses: outbound Amazon SES v2 operation behind the credential seam.
 *
 * No code in this file reads, stores, decrypts, signs with or forwards a
 * vendor credential. The request is handed to an injected
 * `AuthenticatedSender` which mirrors the platform oracle verb
 * `authenticated_send(role, request)`: the extension builds the canonical
 * request (method, path, headers, body); the platform signs it (SigV4) inside
 * its own boundary, sends it to the destination the install's descriptor
 * binds (the SES endpoint and region are never named by the extension), and
 * returns only the downstream response.
 *
 * That verb is not extension-callable yet, so the production default
 * (`refusingSender`) refuses every call with
 * AWS_SES_CREDENTIAL_BROKER_UNAVAILABLE. It performs no network I/O.
 *
 * Operation (openapi operationId): email_send.
 */

import { AwsSesErrorCode, ExtensionError } from "./error.ts";

// ---------------------------------------------------------------------------
// Seam
// ---------------------------------------------------------------------------

/** Credential role the install descriptor binds for SES calls (shape `aws_sigv4`). */
export const AWS_SES_ROLE = "aws-ses";

export type SenderRequest = {
  method: string;
  /**
   * Path-relative request target (e.g. `/v2/email/outbound-emails`). The
   * destination host and region are bound by the operator; the route sender
   * prefixes `sesOrigin(region)` and refuses a target that names a host.
   */
  url: string;
  headers?: Record<string, string>;
  body?: string;
};

export type SenderResponse = {
  status: number;
  headers: Record<string, string>;
  body: string;
};

/** Mirrors the oracle verb `authenticated_send(role, request)`. */
export interface AuthenticatedSender {
  send(role: string, request: SenderRequest): Promise<SenderResponse>;
}

/** Production default: refuses until the platform verb exists. */
export const refusingSender: AuthenticatedSender = {
  async send(): Promise<SenderResponse> {
    throw new ExtensionError(
      AwsSesErrorCode.CREDENTIAL_BROKER_UNAVAILABLE,
      "Amazon SES calls require the platform's authenticated-send verb, which is not available yet. " +
        "No request was made.",
    );
  },
};

// ---------------------------------------------------------------------------
// email_send
// ---------------------------------------------------------------------------

/** An AWS region name, as the issuer registry's `{region}` label accepts it. */
const REGION_RE = /^[a-z]{2}(-[a-z]+)+-[0-9]$/;

/** The SES endpoint origin for a region. The binding decides whether that host is allowed; this only refuses a malformed name. */
export function sesOrigin(region: unknown): string {
  if (typeof region !== "string" || !REGION_RE.test(region)) throw invalid('region must be an AWS region name such as "eu-west-1".');
  return `https://email.${region}.amazonaws.com`;
}

/** SES v2 SendEmail request target (path only; host is bound by the install). */
export const SEND_EMAIL_PATH = "/v2/email/outbound-emails";

export type SendEmailOptions = {
  /** "user@example.com" or "Name <user@example.com>". Must be SES-verified. */
  from: string;
  to: string | string[];
  subject: string;
  /** Either textBody or htmlBody (or both) must be present. */
  textBody?: string;
  htmlBody?: string;
  cc?: string | string[];
  bcc?: string | string[];
  replyTo?: string | string[];
  /** SES configuration set name (for tracking, suppression, deliverability). */
  configurationSetName?: string;
};

export type EmailResult = {
  MessageId: string;
};

const MAX_ERROR_BODY = 500;

function toArray(v: string | string[]): string[] {
  return Array.isArray(v) ? v : [v];
}

function invalid(message: string): ExtensionError {
  return new ExtensionError(AwsSesErrorCode.VALIDATION_ERROR, message);
}

function addressList(value: unknown, name: string, required: boolean): string[] | undefined {
  if (value === undefined || value === null) {
    if (required) throw invalid(`${name} is required.`);
    return undefined;
  }
  if (typeof value !== "string" && !Array.isArray(value)) {
    throw invalid(`${name} must be a string or an array of strings.`);
  }
  const list = toArray(value as string | string[]);
  if (list.length === 0 || list.some((a) => typeof a !== "string" || a.trim().length === 0)) {
    throw invalid(`${name} must contain only non-empty addresses.`);
  }
  return list;
}

function truncate(text: string): string {
  return text.length > MAX_ERROR_BODY ? `${text.slice(0, MAX_ERROR_BODY)}...` : text;
}

/**
 * sendEmail: SES v2 SendEmail through the credential seam.
 */
export async function sendEmail(
  opts: SendEmailOptions,
  sender: AuthenticatedSender = refusingSender,
): Promise<EmailResult> {
  if (typeof opts.from !== "string" || opts.from.trim().length === 0) {
    throw invalid("from is required.");
  }
  if (typeof opts.subject !== "string") {
    throw invalid("subject must be a string.");
  }
  const to = addressList(opts.to, "to", true) as string[];
  const cc = addressList(opts.cc, "cc", false);
  const bcc = addressList(opts.bcc, "bcc", false);
  const replyTo = addressList(opts.replyTo, "replyTo", false);
  if (!opts.textBody && !opts.htmlBody) {
    // Pre-existing behaviour: this case has always carried the INTERNAL_ERROR code.
    throw new ExtensionError(
      AwsSesErrorCode.INTERNAL_ERROR,
      "sendEmail requires either textBody or htmlBody.",
    );
  }

  // SES v2 SendEmail request body (JSON shape per AWS docs).
  const body = JSON.stringify({
    FromEmailAddress: opts.from,
    Destination: {
      ToAddresses: to,
      ...(cc ? { CcAddresses: cc } : {}),
      ...(bcc ? { BccAddresses: bcc } : {}),
    },
    ...(replyTo ? { ReplyToAddresses: replyTo } : {}),
    Content: {
      Simple: {
        Subject: { Data: opts.subject, Charset: "UTF-8" },
        Body: {
          ...(opts.textBody ? { Text: { Data: opts.textBody, Charset: "UTF-8" } } : {}),
          ...(opts.htmlBody ? { Html: { Data: opts.htmlBody, Charset: "UTF-8" } } : {}),
        },
      },
    },
    ...(opts.configurationSetName ? { ConfigurationSetName: opts.configurationSetName } : {}),
  });

  const res = await sender.send(AWS_SES_ROLE, {
    method: "POST",
    url: SEND_EMAIL_PATH,
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body,
  });

  if (res.status < 200 || res.status >= 300) {
    throw new ExtensionError(
      AwsSesErrorCode.INTERNAL_ERROR,
      `SES API error ${res.status}: ${truncate(res.body ?? "") || "(empty)"}`,
      { status: res.status },
    );
  }

  try {
    return JSON.parse(res.body) as EmailResult;
  } catch {
    throw new ExtensionError(
      AwsSesErrorCode.INTERNAL_ERROR,
      "SES returned a non-JSON response to SendEmail.",
      { status: res.status },
    );
  }
}
