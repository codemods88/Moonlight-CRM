import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchWithSafeRedirects } from "../src/lib/outboundUrl";

let receiver: ReturnType<typeof Bun.serve>;
const received: { method: string; path: string; host: string | null; body: string }[] = [];

beforeAll(() => {
  receiver = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/redirect") {
        return new Response(null, {
          status: 302,
          headers: { Location: "/final" },
        });
      }
      received.push({
        method: request.method,
        path: `${url.pathname}${url.search}`,
        host: request.headers.get("host"),
        body: await request.text(),
      });
      return new Response("ok");
    },
  });
});

afterAll(() => {
  receiver?.stop(true);
});

describe("outbound webhook requests", () => {
  it("pins the validated DNS answer instead of resolving the hostname again", async () => {
    const hostname = "rebind.moonlight.test";
    const lookups: string[] = [];
    const answers = [
      ["127.0.0.1"],
      // A second resolution would return a private address. The request must
      // never consult this answer because the first one is pinned to the socket.
      ["10.20.30.40"],
    ];
    const lookup = async (host: string): Promise<string[]> => {
      lookups.push(host);
      return answers[Math.min(lookups.length - 1, answers.length - 1)];
    };
    received.length = 0;

    const response = await fetchWithSafeRedirects(
      `http://${hostname}:${receiver.port}/pinned?source=test`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Moonlight-Test": "pinned" },
        body: '{"ok":true}',
      },
      { allowLoopback: true, lookup },
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
    expect(lookups).toEqual([hostname]);
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual({
      method: "POST",
      path: "/pinned?source=test",
      host: `${hostname}:${receiver.port}`,
      body: '{"ok":true}',
    });
  });

  it("resolves and pins every redirect hop without falling back to native DNS", async () => {
    const hostname = "redirect.moonlight.test";
    let lookups = 0;
    const lookup = async (): Promise<string[]> => {
      lookups += 1;
      return ["127.0.0.1"];
    };
    received.length = 0;

    const response = await fetchWithSafeRedirects(
      `http://${hostname}:${receiver.port}/redirect`,
      { method: "POST", body: "redirected body" },
      { allowLoopback: true, lookup },
    );

    expect(response.status).toBe(200);
    expect(lookups).toBe(2);
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual({
      method: "POST",
      path: "/final",
      host: `${hostname}:${receiver.port}`,
      body: "redirected body",
    });
  });

  it("keeps the original hostname for TLS SNI and certificate validation", async () => {
    const hostname = "secure.moonlight.test";
    const wrongHostname = "wrong.moonlight.test";
    const dir = mkdtempSync(join(tmpdir(), "moonlight-tls-"));
    const keyPath = join(dir, "key.pem");
    const certPath = join(dir, "cert.pem");

    try {
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-sha256",
          "-days",
          "2",
          "-nodes",
          "-keyout",
          keyPath,
          "-out",
          certPath,
          "-subj",
          `/CN=${hostname}`,
          "-addext",
          `subjectAltName=DNS:${hostname}`,
          "-addext",
          "basicConstraints=critical,CA:TRUE",
        ],
        { stdio: "pipe" },
      );

      const key = readFileSync(keyPath);
      const cert = readFileSync(certPath);
      const serverNames: (string | false | null)[] = [];
      const hosts: (string | undefined)[] = [];
      const server = https.createServer({ key, cert }, (request, response) => {
        hosts.push(request.headers.host);
        response.end("secure");
      });
      server.on("secureConnection", (socket) => serverNames.push(socket.servername));
      server.on("tlsClientError", () => undefined);

      try {
        const port = await new Promise<number>((resolve, reject) => {
          server.once("error", reject);
          server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            if (!address || typeof address === "string") {
              reject(new Error("The TLS fixture did not expose a port."));
              return;
            }
            resolve(address.port);
          });
        });
        const lookedUp: string[] = [];
        const lookup = async (host: string): Promise<string[]> => {
          lookedUp.push(host);
          return ["127.0.0.1"];
        };

        const response = await fetchWithSafeRedirects(
          `https://${hostname}:${port}/secure`,
          { method: "POST", body: "tls body" },
          { allowLoopback: true, lookup, ca: cert },
        );

        expect(response.status).toBe(200);
        expect(await response.text()).toBe("secure");
        expect(lookedUp).toEqual([hostname]);
        expect(serverNames).toEqual([hostname]);
        expect(hosts).toEqual([`${hostname}:${port}`]);

        // The certificate is trusted only for `hostname`. A request whose
        // original hostname is not used for validation must be rejected.
        await expect(
          fetchWithSafeRedirects(
            `https://${wrongHostname}:${port}/secure`,
            {},
            { allowLoopback: true, lookup, ca: cert },
          ),
        ).rejects.toThrow(/certificate|altnames|hostname|SSL|TLS/i);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
