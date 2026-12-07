/**
 * The packaged sandbox function for aws-ses: one invoke server serving `send_email`.
 * `bun run build:function` bundles it to dist/function/background.js. The plugin token rides each frame, so each call builds
 * its own sender; the registry client is built from an inert boot context and does no I/O. The credential is bound to the
 * `aws-ses` role by the platform, which signs the request (SigV4) inside its boundary; this code never holds it.
 *
 * `region` (for example "eu-west-1") names the SES endpoint host. The binding pins the hosts the operator allows; a region
 * the binding does not pin is refused by the platform (`host_not_bound`), not routed elsewhere. The credential's own region
 * must match, since the platform signs with the region sealed in the credential.
 */
import { createExtensionClient, dispatchContextFromFrame, startInvokeServer } from "@k9o/extension-runtime";
import { sendEmail, sesOrigin, type SendEmailOptions } from "./outbound.ts";
import { createRouteSender } from "./route-sender.ts";

const EXTENSION_SLUG = "aws-ses";

const registry = createExtensionClient({
  context: { pluginToken: "boot-inert", baseUrl: "http://127.0.0.1:0", projectId: "boot", projectSlug: "boot" },
});

registry.functions.handle("send_email", async (req) => {
  const { region, ...opts } = (req.payload ?? {}) as SendEmailOptions & { region?: unknown };
  const origin = sesOrigin(region);
  const ctx = dispatchContextFromFrame(req.context).client;
  const sender = createRouteSender(
    { baseUrl: ctx.baseUrl, projectSlug: ctx.projectSlug, extensionSlug: ctx.extensionSlug ?? EXTENSION_SLUG, pluginToken: ctx.pluginToken },
    origin,
  );
  return sendEmail(opts as SendEmailOptions, sender);
});

startInvokeServer(registry.functions, { bff: registry.bff, hooks: registry.hooks });
