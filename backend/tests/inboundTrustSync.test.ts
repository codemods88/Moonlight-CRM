import { describe, expect, it } from "bun:test";
import {
  authenticationJson,
  normalizedMessageId,
  parseInboundAuthentication,
  scoreInboundMessage,
} from "../src/services/mailboxSync";

function headers(values: Record<string, string>) {
  return Object.entries(values).map(([key, value]) => ({ key, value, originalKey: key }));
}

const authenticated = { spf: "pass", dkim: "pass", dmarc: "pass", arc: null } as const;

describe("inbound authentication and spam assessment", () => {
  it("parses Authentication-Results and Received-SPF without DNS lookups", () => {
    const parsed = parseInboundAuthentication({
      headers: headers({
        "Authentication-Results": "mx.example; spf=pass smtp.mailfrom=a@example.com; dkim=fail; dmarc=pass",
        "Received-SPF": "neutral (domain does not designate)",
      }),
    });
    expect(parsed).toEqual({ spf: "pass", dkim: "fail", dmarc: "pass", arc: null });
    expect(authenticationJson(parsed)).toContain('"dkim":"fail"');

    expect(
      parseInboundAuthentication({
        headers: headers({ "Received-SPF": "fail (sender not authorized)" }),
      }).spf,
    ).toBe("fail");
  });

  it("keeps authenticated transactional mail clean", () => {
    const assessment = scoreInboundMessage({
      auth: authenticated,
      fromEmail: "buyer@example.com",
      mailboxEmail: "support@brightwave.example",
      subject: "Re: Order 1042",
      text: "Thanks, that works.",
      html: "<p>Thanks, that works.</p>",
    });
    expect(assessment.status).toBe("clean");
    expect(assessment.score).toBeLessThan(3);
  });

  it("flags failed authentication and suspicious content without dropping mail", () => {
    const assessment = scoreInboundMessage({
      auth: { spf: "fail", dkim: "fail", dmarc: "fail", arc: null },
      fromEmail: "notice@example.net",
      mailboxEmail: "support@brightwave.example",
      replyTo: "reply@another.example",
      subject: "Urgent payment: account suspended",
      text: "",
      html: "<a href='https://bit.ly/x'>claim your prize</a> https://a.example https://b.example",
    });
    expect(assessment.status).toBe("suspicious");
    expect(assessment.score).toBeGreaterThanOrEqual(3);
  });

  it("gives external unauthenticated mail a small non-zero score", () => {
    const assessment = scoreInboundMessage({
      auth: { spf: null, dkim: null, dmarc: null, arc: null },
      fromEmail: "person@elsewhere.example",
      mailboxEmail: "support@brightwave.example",
      subject: "Hello",
      text: "Normal note",
      html: null,
    });
    expect(assessment.score).toBeGreaterThan(0);
    expect(assessment.status).toBe("clean");
  });
});

describe("stable synthetic message ids", () => {
  it("reuses the same id for the same mailbox folder uid and validity", () => {
    const first = normalizedMessageId(undefined, "support@example.com", "m1:INBOX:777:42");
    const second = normalizedMessageId(undefined, "support@example.com", "m1:INBOX:777:42");
    const moved = normalizedMessageId(undefined, "support@example.com", "m1:INBOX:778:42");
    expect(first).toBe(second);
    expect(first).not.toBe(moved);
    expect(first.endsWith("@example.com>")).toBe(true);
  });

  it("never overrides a real Message-ID", () => {
    expect(normalizedMessageId("abc@example.com", "support@example.com", "seed")).toBe(
      "<abc@example.com>",
    );
    expect(normalizedMessageId("<abc@example.com>", "support@example.com", "seed")).toBe(
      "<abc@example.com>",
    );
  });
});
