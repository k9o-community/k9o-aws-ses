/**
 * k9o-aws-ses: Amazon SES connector (SES v2 SendEmail over the platform's authenticated-send route).
 *
 * This package holds no credential. It declares the AWS access key pair as a required credential
 * role (`aws-ses`, shape `aws_sigv4`): the operator binds it, and the PLATFORM
 * signs each SES request (SigV4) inside its boundary. The extension builds the
 * canonical request only.
 *
 * Outbound calls (sendEmail, src/outbound.ts) go through the platform's
 * authenticated-send route from the sandbox function in src/background.ts; the
 * default sender still refuses. The key is bound on the `aws-ses` issuer, host
 * `email.{region}.amazonaws.com` (the operator binds the concrete region) and
 * path prefix `/v2/email/outbound-emails`. Install and webhook handling are
 * retired; no code in this version stores, decrypts or signs with a vendor secret.
 */

import type { Manifest } from "@k9o/extension-manifest";
import { MANIFEST_VERSION_V2_LAUNCH } from "@k9o/extension-manifest";

type ListingExtension = {
  listing: {
    tagline: string;
    summary: string;
    description: string;
    appIconUrl?: string;
    bannerUrl?: string;
    previewUrls?: readonly string[];
    categories_secondary: readonly string[];
    keywords: readonly string[];
    // appIconUrl, bannerUrl and previewUrls are not declared: the validator requires an https:// URL and the
    // `/brand/extensions/aws-ses/...` paths are not one. Declare them with the real asset host once it exists.
  };
};

export const manifest: Manifest & ListingExtension = {
  manifest_version: MANIFEST_VERSION_V2_LAUNCH,
  slug: "aws-ses",
  name: "Amazon SES",
  version: "1.0.2",
  publisher: {
    name: "Kilimanjaro",
    url: "https://kilimanjaro.dev"
  },
  description:
    "Send transactional emails via Amazon SES. Region-pinned routing, IAM-credential-based auth, SigV4-signed requests — the lowest per-message cost in the catalogue for high-volume senders.",
  permissions: [{ domain: "egress", action: "authenticated_send", qualifier: ["aws-ses"] }],
  requires: [
    {
      role: "aws-ses",
      issuer: "aws-ses",
      shape: "aws_sigv4",
      destination_hosts: ["email.{region}.amazonaws.com"],
      // Send only. SES v2 shares one host with identity, suppression and configuration-set calls, so the binding is held to the
      // SendEmail target. Give the bound AWS key an IAM policy that allows ses:SendEmail and nothing else.
      destination_path_prefix: "/v2/email/outbound-emails",
    },
  ],
  surfaces: {
    console: null,
    runtime_api: null,
    background_logic: {
      runtime_tier: "wasm",
      functions: [
        {
          name: "send_email",
          runtime: "bun",
          tier: "sandbox",
          entry_point: "src/background.ts",
          description: "Sends one email through Amazon SES v2 SendEmail; the platform signs it with the key bound to the aws-ses role.",
        },
      ],
    },
  },
  attribution: {
    built_by: "Kilimanjaro",
    function_category: "notification-messaging",
  },
  listing: {
    tagline: "Lowest-cost email at scale — SigV4-signed, region-pinned.",
    documentation_url: "https://github.com/k9o-community/k9o-aws-ses/docs/",
    summary: "Amazon SES email — lowest cost at scale, SigV4-signed, region-pinned.",
    description: [
      "**Send transactional email through Amazon SES** at the lowest per-message cost in the industry.",
      "",
      "- **SigV4-signed sends**",
      "- **Region-pinned dispatch** matched to your data-custody zone (us-east-1 / eu-west-1 / etc.)",
      "",
      "Requires an IAM role with ses:SendEmail.",
    ].join("\n"),

    categories_secondary: ["email", "notifications", "aws", "developer-tools"],
    keywords: ["aws", "ses", "amazon", "email", "transactional", "sigv4", "high-volume"],
  },
};
