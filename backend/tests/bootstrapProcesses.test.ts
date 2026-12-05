import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { getTestServer } from "./helpers";

const root = join(import.meta.dir, "..", "..");

beforeAll(async () => {
  delete process.env.SMTP_URL;
  delete process.env.EMAIL_OUTBOX_DIR;
  delete process.env.SETUP_TOKEN;
  delete process.env.REQUIRE_EMAIL_VERIFICATION;
  await getTestServer({ seed: false });
});

afterAll(() => {
  delete process.env.SETUP_TOKEN;
  delete process.env.REQUIRE_EMAIL_VERIFICATION;
});

async function claimInChild(): Promise<{ token: string | null }> {
  const script = `
    import { claimWorkspaceBootstrap, failWorkspaceBootstrap } from "./backend/src/lib/workspaceBootstrap";
    const { prismaUnscoped } = await import("./backend/src/lib/prisma");
    const token = await claimWorkspaceBootstrap();
    console.log(JSON.stringify({ token }));
    if (token) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      await failWorkspaceBootstrap(token, new Error("process test release"));
    }
    await prismaUnscoped.$disconnect();
  `;
  const proc = Bun.spawn([process.execPath, "-e", script], {
    cwd: root,
    env: { ...process.env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (code !== 0) throw new Error(`Child bootstrap process failed: ${stderr}`);
  const line = stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .at(-1);
  if (!line) throw new Error(`Child bootstrap process produced no result: ${stderr}`);
  return JSON.parse(line) as { token: string | null };
}

describe("cross-process bootstrap claim", () => {
  it("lets only one OS process acquire the claim", async () => {
    const [first, second] = await Promise.all([claimInChild(), claimInChild()]);
    expect([first.token, second.token].filter(Boolean)).toHaveLength(1);
  });
});
