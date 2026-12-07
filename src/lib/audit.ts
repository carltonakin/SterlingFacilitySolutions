import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { env } from "../config/env.js";

export function hashIp(ip?: string): string | undefined {
  if (!ip || !env.IP_HASH_SALT) return undefined;
  return createHash("sha256").update(`${env.IP_HASH_SALT}:${ip}`).digest("hex");
}

export function auditData(input: {
  actorUserId?: string;
  action: string;
  entityType: string;
  entityId?: string;
  changes?: unknown;
  ip?: string;
}): Prisma.AuditLogCreateInput {
  return {
    actorUserId: input.actorUserId,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    changes: input.changes === undefined ? undefined : JSON.stringify(input.changes),
    ipHash: hashIp(input.ip)
  };
}
