import { prisma } from "../lib/prisma";
import { seedDatabase } from "./index";

const reset = process.argv.includes("--reset");
if (
  process.env.NODE_ENV === "production" &&
  (process.env.ALLOW_DEMO_SEED ?? "").trim().toLowerCase() !== "true"
) {
  throw new Error("Refusing to seed the known demo account in production. Set ALLOW_DEMO_SEED=true only for an intentional demo instance.");
}
const result = await seedDatabase({ reset });
console.log(
  `[seed] ${reset ? "reset" : "seeded"} at ${result.seedDate}:`,
  Object.entries(result.counts)
    .map(([key, value]) => `${key}=${value}`)
    .join(" "),
);
await prisma.$disconnect();
