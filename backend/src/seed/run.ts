import { prisma } from "../lib/prisma";
import { seedDatabase } from "./index";

const reset = process.argv.includes("--reset");
const result = await seedDatabase({ reset });
console.log(
  `[seed] ${reset ? "reset" : "seeded"} at ${result.seedDate}:`,
  Object.entries(result.counts)
    .map(([key, value]) => `${key}=${value}`)
    .join(" "),
);
await prisma.$disconnect();
