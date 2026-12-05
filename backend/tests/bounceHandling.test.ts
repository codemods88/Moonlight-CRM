import { describe, expect, it } from "bun:test";
import type { Email } from "postal-mime";
import { isComplaintFeedback, parseDeliveryReport } from "../src/services/mailboxSync";

function reportEmail(input: {
  contentType: string;
  from?: string;
  text?: string;
  attachments?: { mimeType: string; content: string }[];
}): Email {
  return {
    headers: [{ key: "Content-Type", value: input.contentType }],
    from: { name: "Mail Delivery", address: input.from ?? "mailer-daemon@example.com" },
    text: input.text ?? "",
    attachments: (input.attachments ?? []).map((attachment) => ({
      mimeType: attachment.mimeType,
      content: Buffer.from(attachment.content),
      encoding: "utf8",
    })),
  } as unknown as Email;
}

describe("delivery report parsing", () => {
  it("classifies a 5.x.x failure as permanent and keeps the status detail", () => {
    const email = reportEmail({
      contentType: "multipart/report; report-type=delivery-status",
      attachments: [
        {
          mimeType: "message/delivery-status",
          content: [
            "Reporting-MTA: dns; mx.example.com",
            "",
            "Final-Recipient: rfc822; bounced@example.com",
            "Action: failed",
            "Status: 5.1.1",
            "Diagnostic-Code: smtp; 550 5.1.1 The address does not exist",
            "Original-Message-ID: <sent-123@brightwavesolar.example>",
          ].join("\n"),
        },
      ],
    });
    const report = parseDeliveryReport(email);
    expect(report?.kind).toBe("dsn");
    expect(report?.recipient).toBe("bounced@example.com");
    expect(report?.status).toBe("5.1.1");
    expect(report?.action).toBe("failed");
    expect(report?.permanent).toBe(true);
    expect(report?.delayed).toBe(false);
    expect(report?.diagnostic).toContain("550 5.1.1");
    expect(report?.originalMessageId).toBe("<sent-123@brightwavesolar.example>");
  });

  it("classifies a 4.x.x delay as retryable rather than permanent", () => {
    const report = parseDeliveryReport(
      reportEmail({
        contentType: "multipart/report; report-type=delivery-status",
        attachments: [
          {
            mimeType: "message/delivery-status",
            content: [
              "Final-Recipient: rfc822; slow@example.com",
              "Action: delayed",
              "Status: 4.4.1",
              "Diagnostic-Code: smtp; 421 4.4.1 Connection timed out",
            ].join("\n"),
          },
        ],
      }),
    );
    expect(report?.status).toBe("4.4.1");
    expect(report?.action).toBe("delayed");
    expect(report?.permanent).toBe(false);
    expect(report?.delayed).toBe(true);
  });

  it("does not treat a failure without a status as a permanent bounce", () => {
    const report = parseDeliveryReport(
      reportEmail({
        contentType: "multipart/report; report-type=delivery-status",
        attachments: [
          {
            mimeType: "message/delivery-status",
            content: ["Final-Recipient: rfc822; unknown@example.com", "Action: failed"].join("\n"),
          },
        ],
      }),
    );
    expect(report?.action).toBe("failed");
    expect(report?.status).toBeNull();
    expect(report?.permanent).toBe(false);
    expect(report?.delayed).toBe(false);
  });

  it("recognizes an ARF abuse report and its original recipient", () => {
    const report = parseDeliveryReport(
      reportEmail({
        contentType: "multipart/report; report-type=feedback-report",
        attachments: [
          {
            mimeType: "message/feedback-report",
            content: [
              "Feedback-Type: abuse",
              "User-Agent: SomeProvider/1.0",
              "Original-Rcpt-To: complainer@example.com",
              "Original-Message-ID: <sent-456@brightwavesolar.example>",
            ].join("\n"),
          },
        ],
      }),
    );
    expect(report?.kind).toBe("arf");
    expect(report?.recipient).toBe("complainer@example.com");
    expect(report?.feedbackType).toBe("abuse");
    expect(report?.originalMessageId).toBe("<sent-456@brightwavesolar.example>");
    expect(isComplaintFeedback(report?.feedbackType ?? null)).toBe(true);
  });

  it("falls back to the attached original To header for an ARF report", () => {
    const report = parseDeliveryReport(
      reportEmail({
        contentType: "multipart/report; report-type=feedback-report",
        attachments: [
          { mimeType: "message/feedback-report", content: "Feedback-Type: fraud\n" },
          {
            mimeType: "message/rfc822",
            content: ["From: sender@example.com", "To: victim@example.com", "Subject: Hi", "", "Body"].join("\n"),
          },
        ],
      }),
    );
    expect(report?.recipient).toBe("victim@example.com");
    expect(isComplaintFeedback(report?.feedbackType ?? null)).toBe(true);
  });

  it("does not suppress a not-spam feedback report", () => {
    expect(isComplaintFeedback("not-spam")).toBe(false);
    expect(isComplaintFeedback("abuse")).toBe(true);
    expect(isComplaintFeedback("fraud")).toBe(true);
  });

  it("ignores ordinary mail", () => {
    expect(parseDeliveryReport(reportEmail({ contentType: "text/plain", from: "customer@example.com" }))).toBeNull();
  });
});
