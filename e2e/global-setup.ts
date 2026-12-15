import { assertSafeE2eEnvironment } from "./helpers/guards.js";
import { resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

export default async function globalSetup(): Promise<void> {
  assertSafeE2eEnvironment();
  await resetAndSeedE2eDatabase();
}
