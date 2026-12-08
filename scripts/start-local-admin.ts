import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import { hashLocalAdminPassword, localAdminEmail } from "../src/config/local-admin.js";

async function start() {
  dotenv.config({ quiet: true });
  if (process.env.NODE_ENV && process.env.NODE_ENV !== "development") {
    throw new Error("Local admin is available in development only.");
  }
  const port = process.argv[2] ?? process.env.PORT ?? "3000";
  if (!/^\d{4,5}$/.test(port) || Number(port) > 65535) throw new Error("Choose a four- or five-digit local port.");
  process.env.NODE_ENV = "development";
  process.env.PORT = port;
  process.env.APP_BASE_URL = `http://127.0.0.1:${port}`;

  const directory = path.join(process.env.LOCALAPPDATA ?? path.join(homedir(), ".local", "state"), "SterlingFacilitySolutions");
  const credentialsPath = path.join(directory, "local-admin-sign-in.txt");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    const password = randomBytes(24).toString("base64url");
    await writeFile(credentialsPath, `Email: ${localAdminEmail}\nPassword: ${password}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const password = (await readFile(credentialsPath, "utf8")).match(/^Password: ([A-Za-z0-9_-]{32})\s*$/m)?.[1];
  if (!password) throw new Error("The local credential file could not be read.");
  process.env.LOCAL_ADMIN_PASSWORD_HASH = await hashLocalAdminPassword(password);

  const { seededLocalAdmin } = await import("../src/services/local-admin-auth.js");
  if (!await seededLocalAdmin()) throw new Error("The development database needs the active seeded administrator and its Admin role.");
  console.log(`Local admin portal at ${process.env.APP_BASE_URL}/portal.html`);
  console.log(`Sign-in details saved in ${credentialsPath}`);
  await import("../src/server.js");
}

start().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Local admin could not start.");
  process.exitCode = 1;
});
