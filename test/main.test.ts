import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { manifest } from "../manifest.ts";
import * as main from "../src/main.ts";
import {
  sendEmail,
  refusingSender,
  AWS_SES_ROLE,
  SEND_EMAIL_PATH,
  type AuthenticatedSender,
  type SenderRequest,
  type SenderResponse,
} from "../src/outbound.ts";
import { AwsSesErrorCode, ExtensionError } from "../src/error.ts";

type Call = { role: string; request: SenderRequest };

function fakeSender(
  res: Partial<SenderResponse> | ((r: SenderRequest) => Partial<SenderResponse>) = {},
): { sender: AuthenticatedSender; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    sender: {
      async send(role, request) {
        calls.push({ role, request });
        const r = typeof res === "function" ? res(request) : res;
        return { status: 200, headers: {}, body: JSON.stringify({ MessageId: "ses-msg-001" }), ...r };
      },
    },
  };
}

async function failure(p: Promise<unknown>): Promise<ExtensionError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ExtensionError);
    return e as ExtensionError;
  }
  throw new Error("expected rejection");
}

const BASE = { from: "sender@verified.com", to: "user@example.com", subject: "Hi", textBody: "Hello" };

describe("aws-ses manifest", () => {
  test("slug is 'aws-ses'", () => {
    expect(manifest.slug).toBe("aws-ses");
  });

  test("attribution.trailblazer is omitted (platform-assigned)", () => {
    expect(manifest.attribution?.trailblazer).toBeUndefined();
  });

  test("the only permission is authenticated send for the aws-ses role", () => {
    expect(manifest.permissions).toEqual([{ domain: "egress", action: "authenticated_send", qualifier: ["aws-ses"] }]);
  });

  test("declares no hooks (the validator refuses hooks without runtime_api.function; none exists)", () => {
    expect((manifest as unknown as Record<string, unknown>)["hooks"]).toBeUndefined();
  });

  test("requires exactly the aws-ses credential role with shape aws_sigv4", () => {
    expect(manifest.requires).toEqual([
      { role: "aws-ses", issuer: "aws-ses", shape: "aws_sigv4", destination_hosts: ["email.{region}.amazonaws.com"], destination_path_prefix: "/v2/email/outbound-emails" },
    ]);
    expect(AWS_SES_ROLE).toBe("aws-ses");
  });

});

describe("sendEmail request shape (fake sender)", () => {
  test("POSTs the path-relative SES v2 target with the bound role", async () => {
    const { sender, calls } = fakeSender();
    const out = await sendEmail({ ...BASE, htmlBody: "<b>Hello</b>" }, sender);
    expect(out).toEqual({ MessageId: "ses-msg-001" });
    expect(calls).toHaveLength(1);
    const { role, request } = calls[0]!;
    expect(role).toBe("aws-ses");
    expect(request.method).toBe("POST");
    expect(request.url).toBe("/v2/email/outbound-emails");
    expect(SEND_EMAIL_PATH).toBe("/v2/email/outbound-emails");
    expect(request.url.startsWith("/")).toBe(true);
    expect(request.url).not.toMatch(/amazonaws|https?:/);
    expect(request.headers).toEqual({ Accept: "application/json", "Content-Type": "application/json" });
    expect(JSON.parse(request.body!)).toEqual({
      FromEmailAddress: "sender@verified.com",
      Destination: { ToAddresses: ["user@example.com"] },
      Content: {
        Simple: {
          Subject: { Data: "Hi", Charset: "UTF-8" },
          Body: {
            Text: { Data: "Hello", Charset: "UTF-8" },
            Html: { Data: "<b>Hello</b>", Charset: "UTF-8" },
          },
        },
      },
    });
  });

  test("no auth, api-key or x-amz header is set", async () => {
    const { sender, calls } = fakeSender();
    await sendEmail(BASE, sender);
    const names = Object.keys(calls[0]!.request.headers ?? {}).map((h) => h.toLowerCase());
    for (const n of names) {
      expect(n).not.toMatch(/authorization|api-key|x-amz|token|secret/);
    }
    expect(JSON.stringify(calls[0]!.request)).not.toMatch(/AWS4-HMAC|Signature=|AKIA/);
  });

  test("optional recipients, reply-to and configuration set", async () => {
    const { sender, calls } = fakeSender();
    await sendEmail(
      {
        ...BASE,
        to: ["a@x.com", "b@x.com"],
        cc: "c@x.com",
        bcc: ["d@x.com"],
        replyTo: "r@x.com",
        configurationSetName: "cfg",
      },
      sender,
    );
    const body = JSON.parse(calls[0]!.request.body!);
    expect(body.Destination).toEqual({
      ToAddresses: ["a@x.com", "b@x.com"],
      CcAddresses: ["c@x.com"],
      BccAddresses: ["d@x.com"],
    });
    expect(body.ReplyToAddresses).toEqual(["r@x.com"]);
    expect(body.ConfigurationSetName).toBe("cfg");
    expect(body.Content.Simple.Body.Html).toBeUndefined();
  });

  test("optional fields are omitted when absent", async () => {
    const { sender, calls } = fakeSender();
    await sendEmail(BASE, sender);
    const body = JSON.parse(calls[0]!.request.body!);
    expect(Object.keys(body).sort()).toEqual(["Content", "Destination", "FromEmailAddress"]);
    expect(Object.keys(body.Destination)).toEqual(["ToAddresses"]);
  });
});

describe("sendEmail validation (no call is made)", () => {
  async function rejected(opts: Record<string, unknown>, code: string, msg: RegExp) {
    const { sender, calls } = fakeSender();
    const e = await failure(sendEmail(opts as never, sender));
    expect(e.code).toBe(code);
    expect(e.message).toMatch(msg);
    expect(calls).toHaveLength(0);
  }

  test("neither textBody nor htmlBody (INTERNAL_ERROR, as before)", async () => {
    await rejected(
      { from: "f@v.com", to: "t@v.com", subject: "x" },
      "AWS_SES_INTERNAL_ERROR",
      /textBody or htmlBody/,
    );
  });

  test("missing or blank from", async () => {
    await rejected({ ...BASE, from: "" }, "AWS_SES_VALIDATION_ERROR", /from is required/);
    await rejected({ ...BASE, from: "   " }, "AWS_SES_VALIDATION_ERROR", /from is required/);
  });

  test("missing, empty or blank to", async () => {
    await rejected({ ...BASE, to: undefined }, "AWS_SES_VALIDATION_ERROR", /to is required/);
    await rejected({ ...BASE, to: [] }, "AWS_SES_VALIDATION_ERROR", /to must contain/);
    await rejected({ ...BASE, to: ["a@x.com", " "] }, "AWS_SES_VALIDATION_ERROR", /to must contain/);
  });

  test("non-string address types and bad optional lists", async () => {
    await rejected({ ...BASE, to: 5 }, "AWS_SES_VALIDATION_ERROR", /to must be a string/);
    await rejected({ ...BASE, cc: [""] }, "AWS_SES_VALIDATION_ERROR", /cc must contain/);
    await rejected({ ...BASE, bcc: [] }, "AWS_SES_VALIDATION_ERROR", /bcc must contain/);
    await rejected({ ...BASE, replyTo: [""] }, "AWS_SES_VALIDATION_ERROR", /replyTo must contain/);
  });

  test("non-string subject", async () => {
    await rejected({ ...BASE, subject: 3 }, "AWS_SES_VALIDATION_ERROR", /subject must be a string/);
  });
});

describe("sendEmail response and error mapping", () => {
  test("non-2xx -> INTERNAL_ERROR carrying status and body", async () => {
    const { sender } = fakeSender({ status: 400, body: '{"message":"Email address is not verified."}' });
    const e = await failure(sendEmail(BASE, sender));
    expect(e.code).toBe(AwsSesErrorCode.INTERNAL_ERROR);
    expect(e.message).toBe('SES API error 400: {"message":"Email address is not verified."}');
    expect(e.details).toEqual({ status: 400 });
  });

  test("3xx is an error too", async () => {
    const { sender } = fakeSender({ status: 301, body: "" });
    const e = await failure(sendEmail(BASE, sender));
    expect(e.code).toBe("AWS_SES_INTERNAL_ERROR");
    expect(e.message).toContain("301");
  });

  test("error body is truncated at 500 chars", async () => {
    const { sender } = fakeSender({ status: 500, body: "x".repeat(900) });
    const e = await failure(sendEmail(BASE, sender));
    expect(e.message).toBe(`SES API error 500: ${"x".repeat(500)}...`);
  });

  test("non-JSON 2xx -> INTERNAL_ERROR", async () => {
    const { sender } = fakeSender({ status: 200, body: "<html>" });
    const e = await failure(sendEmail(BASE, sender));
    expect(e.code).toBe("AWS_SES_INTERNAL_ERROR");
    expect(e.message).toContain("non-JSON");
  });
});

describe("refusingSender (production default)", () => {
  test("rejects with AWS_SES_CREDENTIAL_BROKER_UNAVAILABLE and makes no fetch", async () => {
    const realFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response("{}");
    }) as unknown as typeof fetch;
    try {
      const direct = await failure(refusingSender.send(AWS_SES_ROLE, { method: "POST", url: "/x" }));
      expect(direct.code).toBe("AWS_SES_CREDENTIAL_BROKER_UNAVAILABLE");
      const viaOp = await failure(sendEmail(BASE));
      expect(viaOp.code).toBe("AWS_SES_CREDENTIAL_BROKER_UNAVAILABLE");
      expect(viaOp.code).toBe(AwsSesErrorCode.CREDENTIAL_BROKER_UNAVAILABLE);
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("retired entry points", () => {
  test("install refuses with the typed code, whatever it is given", async () => {
    const realFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response("{}");
    }) as unknown as typeof fetch;
    try {
      const e = await failure(main.install({ config: { anything: "x" } }));
      expect(e.code).toBe("AWS_SES_CREDENTIAL_BROKER_UNAVAILABLE");
      expect(e.message).toBe(main.RETIRED_MESSAGE);
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("uninstall is a harmless no-op", () => {
    expect(main.uninstall()).toBeUndefined();
  });

  test("main.ts re-exports the seam and the operation", () => {
    expect(main.sendEmail).toBe(sendEmail);
    expect(main.refusingSender).toBe(refusingSender);
    expect(main.AWS_SES_ROLE).toBe("aws-ses");
  });
});

describe("no vendor-credential custody in src", () => {
  const srcDir = join(import.meta.dir, "..", "src");
  const files = readdirSync(srcDir).filter((f) => f.endsWith(".ts"));
  const banned: Array<[string, RegExp]> = [
    ["kibo", /kibo/i],
    ["client_secret", /client_secret/i],
    ["refresh_token", /refresh_token/i],
    ["Authorization", /authorization/i],
    ["process.env", /process\.env/],
    ["secretAccessKey", /secretAccessKey/i],
    ["sigv4 helper import", /@k9o-shared|_shared-sigv4|from\s+["'][^"']*sigv4/i],
    ["x-amz header", /x-amz-/i],
  ];

  test("src has files to scan", () => {
    expect(files).toEqual(expect.arrayContaining(["error.ts", "main.ts", "outbound.ts"]));
  });

  for (const [name, re] of banned) {
    test(`no src file contains ${name}`, () => {
      // route-sender.ts sends the frame's plugin token to the platform's own route, so it names `authorization`; it is held to the
      // narrower test below instead.
      const hits = files.filter((f) => !(name === "Authorization" && f === "route-sender.ts") && re.test(readFileSync(join(srcDir, f), "utf8")));
      expect(hits).toEqual([]);
    });
  }

  test("route-sender.ts names authorization once, for the plugin token to the platform route, and never for SES", () => {
    const text = readFileSync(join(srcDir, "route-sender.ts"), "utf8");
    expect(text).toContain("authorization: `Bearer ${ctx.pluginToken}`");
    expect(text).not.toMatch(/amazonaws\.com/);
    expect(text).not.toMatch(/x-amz|AWS4|AKIA/i);
  });

  test("outbound.ts performs no I/O of its own", () => {
    const text = readFileSync(join(srcDir, "outbound.ts"), "utf8");
    expect(/\bfetch\s*\(/.test(text)).toBe(false);
    // The one place a host is named is the regional endpoint template in sesOrigin; no other src file names a host.
    const code = text.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code.match(/amazonaws\.com/g)?.length).toBe(1);
    expect(code).toContain("`https://email.${region}.amazonaws.com`");
    for (const f of files.filter((x) => x !== "outbound.ts")) {
      expect(readFileSync(join(srcDir, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/amazonaws\.com/);
    }
  });
});
