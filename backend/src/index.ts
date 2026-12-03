import { ensureAuthSecret } from "./lib/authSecret";

// The secret must exist before Better Auth (and anything importing it) loads.
ensureAuthSecret();

const { startServer } = await import("./server");
await startServer();
