import { afterEach, describe, expect, it } from "bun:test";
import { assertSafeMailHost } from "../src/lib/mailboxValidation";

const original = process.env.MAILBOX_ALLOW_PRIVATE_HOSTS;

afterEach(() => {
  if (original === undefined) delete process.env.MAILBOX_ALLOW_PRIVATE_HOSTS;
  else process.env.MAILBOX_ALLOW_PRIVATE_HOSTS = original;
});

describe("mailbox host validation", () => {
  it("rejects short, integer and IPv4-mapped loopback literals", async () => {
    delete process.env.MAILBOX_ALLOW_PRIVATE_HOSTS;
    for (const host of [
      "127.1",
      "2130706433",
      "::ffff:7f00:1",
      "::ffff:127.0.0.1",
      "0000:0000:0000:0000:0000:0000:0000:0001",
      "::127.0.0.1",
      "fec0::1",
      "64:ff9b::7f00:1",
      "localhost",
    ]) {
      await expect(assertSafeMailHost(host)).rejects.toBeDefined();
    }
  });

  it("still permits explicit private-host development when opted in", async () => {
    process.env.MAILBOX_ALLOW_PRIVATE_HOSTS = "true";
    await expect(assertSafeMailHost("127.0.0.1")).resolves.toBeUndefined();
  });
});
