import { randomBytes } from "node:crypto";

export function createReference(prefix: string): string {
  const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  return `${prefix}-${day}-${randomBytes(12).toString("hex").toUpperCase()}`;
}
