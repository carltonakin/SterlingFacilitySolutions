import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

export const localAdminEmail = "admin@example.invalid";
export const localAdminSubject = "synthetic-admin-subject";
export const localAdminPasswordFormat = /^[0-9a-f]{32}\.[0-9a-f]{128}$/;
const deriveKey = promisify(scrypt);

export async function hashLocalAdminPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const key = await deriveKey(password, salt, 64) as Buffer;
  return `${salt}.${key.toString("hex")}`;
}

export async function verifyLocalAdminPassword(password: string, hash: string) {
  const [salt = "", expected = ""] = hash.split(".");
  const key = await deriveKey(password, salt, 64) as Buffer;
  return timingSafeEqual(key, Buffer.from(expected, "hex"));
}
