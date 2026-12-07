import { env } from "../src/config/env.js";
import { prisma } from "../src/lib/prisma.js";
import { cliDemoAction, DemoSetupError, demoConfig, providerForDemo, provisionDemo } from "../src/services/demo-admin.js";

async function main() {
  const action = cliDemoAction(process.argv[2]);
  const config = demoConfig(process.env, action, env.SUPABASE_URL);
  await provisionDemo(config, providerForDemo(), action);
  console.log(action === "seed" ? "Demo administrator is ready in the verified isolated environment." : "Demo administrator cleanup completed.");
}

main().catch((error: unknown) => {
  // Keep provider and database error details out of the command output.
  console.error(error instanceof DemoSetupError ? error.message : "Demo operation failed. Verify the isolated targets and retry the same command.");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
