# Amazon SES

Sends transactional email through the Amazon SES v2 `SendEmail` API.

## Contents

1. [Quick start](#1-quick-start)
2. [What it does and does not do](#2-what-it-does-and-does-not-do)
3. [Requirements](#3-requirements)
4. [Install and configure](#4-install-and-configure)
5. [Troubleshooting](#5-troubleshooting)
6. [What it stores and where it sends data](#6-what-it-stores-and-where-it-sends-data)
7. [Limits](#7-limits)
8. [Placeholders](#8-placeholders)
9. [Where to go next](#9-where-to-go-next)

## 1. Quick start

Install the extension and bind its credential ([Install and configure](#4-install-and-configure)), then call it from server code.

Illustrative: shows the shape of the call. Replace the placeholders for your project.

```ts
import { createClient } from "@k9o/core";

const k9o = createClient({
  baseUrl: "<gateway-url>",
  apiKey: process.env.K9O_API_KEY,
  orgSlug: "<org-slug>",
  projectSlug: "<project-slug>",
});

const result = await k9o.extensions.get("aws-ses").functions.sendEmail({
  region: "<aws-region>",
  from: "<sender-address>",
  to: "<recipient-address>",
  subject: "Hello",
  textBody: "Sent through Amazon SES.",
});
console.log(result);
```

Backend functions are called with the server SDK only. Values in angle brackets are listed in [Placeholders](#8-placeholders).

Each function has a Platform SDK sample (`.ts`) and a curl sample (`.sh`) in [snippets/illustrative/](snippets/illustrative/).

## 2. What it does and does not do

The extension builds one SES v2 `SendEmail` request and sends it through the platform's authenticated-send route. The platform signs the request with SigV4 using the AWS access key pair you bind. The extension never holds or sees the key.

| Function | What it does |
|---|---|
| `send_email` | Sends one email through SES v2 `SendEmail`. |

Input fields are `region` (required, an AWS region name that selects the SES endpoint), `from` (must be SES-verified), `to`, `cc`, `bcc`, `replyTo`, `subject`, and either `textBody` or `htmlBody` (or both). An SES configuration set name can be passed as `configurationSetName` for tracking and suppression. The result carries SES's `MessageId`.

It does not:

- Call any SES operation other than `SendEmail`.
- Receive bounce, complaint or delivery events.
- Route a send to a region you did not bind.

## 3. Requirements

- A credential role named `aws-ses` (shape `aws_sigv4`), bound to an AWS access key pair.
- The host `email.{region}.amazonaws.com`. You bind the concrete region at install, so sends stay in that region. The `region` in each call and the region of the credential must match it.
- The binding is limited to the path prefix `/v2/email/outbound-emails`. Give the AWS key an IAM policy that allows `ses:SendEmail` and nothing else.
- A sender address or domain verified in SES for that region.

## 4. Install and configure

1. Install the extension in your project.
2. Bind the `aws-ses` role to the AWS access key pair and the concrete region.

Settings: none.

Permissions: `egress authenticated_send` on the `aws-ses` role only.

## 5. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `AWS_SES_VALIDATION_ERROR` | `region`, `from`, `subject` or an address list is missing or malformed. | Correct the field named in the message. |
| `AWS_SES_INTERNAL_ERROR` before any send | Neither `textBody` nor `htmlBody` is present. | Supply at least one. |
| `AWS_SES_INTERNAL_ERROR` with a `status` | SES answered with an error status or a body that is not JSON. | Read the status and message; check sender verification and the IAM policy. |
| `AWS_SES_CREDENTIAL_BROKER_UNAVAILABLE` | The platform's authenticated send did not complete, and no SES response was received. The error details carry `platformStatus` and `platformCode`. | Check that the role is bound and that the request's host and path are inside the binding. |
| `platformCode` is `host_not_bound` | The call's `region` is not the bound region. | Pass the bound region. |

## 6. What it stores and where it sends data

The extension declares no tables and keeps nothing between calls.

It sends the message (sender, recipients, subject, bodies and configuration set name) to `email.{region}.amazonaws.com`, the one vendor host it calls.

## 7. Limits

- One `SendEmail` request per call.
- `region` must be an AWS region name such as `eu-west-1`.
- The SES error body in an error message is cut at 500 characters.
- Sending quotas and message size limits are those of your SES account.

## 8. Placeholders

| Placeholder | Stands for | Where to find it |
|---|---|---|
| <gateway-url> | Base URL of your platform API, scheme and host only | From the operator of your deployment |
| <org-slug> | Your organization's slug | Your organization settings |
| <project-slug> | The project the extension is installed in | Your project settings |
| <aws-region> | The AWS region of your SES identity | The region bound to the `aws-ses` role |
| <sender-address> | An address verified in SES | Amazon SES console, verified identities |
| <recipient-address> | The address to send to | Your application |
| `$K9O_BASE_URL` | Base URL of your platform API (curl samples) | From the operator of your deployment |
| `$K9O_PROJECT` | The slug of your project (curl samples) | Your project settings |
| `$K9O_API_KEY` | Your project API key, read from the environment | Your project settings |

## 9. Where to go next

- [Extension manifest](../manifest.ts): the functions, permissions and credential roles.
- [License](../LICENSE)
