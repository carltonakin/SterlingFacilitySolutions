import { describe, expect, it } from "vitest";
import { deliveryOutcome } from "../src/services/outbox-service.js";

describe("outbox retry timing", () => {
  it("schedules retry without recording a delivery", () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const failure = deliveryOutcome(new Error("sensitive provider details"), 1, now);
    expect(failure.status).toBe("Retry");
    expect(failure.nextAttemptAt.getTime()).toBeGreaterThan(now.getTime());
    expect(failure.processedAt).toBeNull();
    expect(failure.lastError).not.toContain("sensitive");
  });

  it("marks exhausted work as failed", () => {
    const now = new Date("2026-12-05T12:00:00Z");
    expect(deliveryOutcome(new Error("offline"), 100, now)).toMatchObject({ status: "Failed", processedAt: now });
  });
});
