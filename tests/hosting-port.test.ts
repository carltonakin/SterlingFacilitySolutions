import { afterEach, describe, expect, it, vi } from "vitest";

async function loadPort(port: string | undefined, platformPort: string | undefined) {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("APP_BASE_URL", "https://sterling-test.example.invalid");
  vi.stubEnv("DATABASE_URL", "sqlserver://127.0.0.1:1;database=sterling_test;encrypt=true;trustServerCertificate=false");
  vi.stubEnv("PORT", port);
  vi.stubEnv("HTTP_PLATFORM_PORT", platformPort);
  const { env } = await import("../src/config/env.js");
  return env.PORT;
}

afterEach(() => vi.unstubAllEnvs());

describe("hosting port", () => {
  it("takes the IIS-assigned port over an unexpanded placeholder or a fixed PORT", async () => {
    await expect(loadPort("%HTTP_PLATFORM_PORT%", " 49152 ")).resolves.toBe(49152);
    await expect(loadPort("3000", "49153")).resolves.toBe(49153);
  });

  it("still accepts a normal TCP port or an IIS named pipe without HttpPlatformHandler", async () => {
    await expect(loadPort(" 3000 ", undefined)).resolves.toBe(3000);
    const namedPipe = String.raw`\\.\pipe\sterling-hosting-test`;
    await expect(loadPort(namedPipe, undefined)).resolves.toBe(namedPipe);
  });

  it("rejects an unresolved IIS placeholder when no assigned port is available", async () => {
    await expect(loadPort("%HTTP_PLATFORM_PORT%", undefined)).rejects.toThrow(/port assigned by HttpPlatformHandler/);
  });
});
