import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import dotenv from "dotenv";
import { prisma } from "../src/lib/prisma.js";
import { hashPortalAdminPassword } from "../src/services/portal-admin-auth.js";

dotenv.config({ quiet: true });

async function provision() {
  const email = z.email().max(320).parse(process.argv[2]).toLowerCase();
  const database = z.string().min(1).parse(process.argv[3]);
  const [target] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT DB_NAME() AS name`;
  if (target?.name !== database) throw new Error("The connected database does not match the selected target.");

  const password = randomBytes(32).toString("base64url");
  const passwordHash = await hashPortalAdminPassword(password);
  const directory = await mkdtemp(join(tmpdir(), "sterling-portal-admin-"));
  const passwordFile = join(directory, "password.txt");
  await writeFile(passwordFile, `${password}\n`, { flag: "wx", mode: 0o600 });

  await prisma.$transaction(async (tx) => {
    const existing = await tx.user.findFirst({ where: { email }, select: { id: true } });
    if (existing) throw new Error("The username already belongs to a user in the selected database.");
    const user = await tx.user.create({ data: { email, supabaseSubject: `portal-admin:${randomUUID()}` } });
    await tx.userProfile.create({ data: { userId: user.id } });
    await tx.roleAssignment.create({ data: { userId: user.id, role: "Admin" } });
    await tx.$executeRaw`INSERT INTO dbo.portal_admin_credentials (user_id, password_hash) VALUES (${user.id}, ${passwordHash})`;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

  console.log(JSON.stringify({ database, username: email, role: "Admin", passwordFile }));
}

provision().catch((error: unknown) => {
  const message = error instanceof Error ? error.message.split("\n")[0] : "Unknown error";
  console.error(`Admin provisioning failed. ${message}`);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
