import { describe, expect, it } from "vitest";
import { assertTransition } from "../src/domain/state-machines.js";

describe("explicit state machines", () => {
  it("allows documented forward job transitions", () => {
    expect(() => assertTransition("job", "Assigned", "En Route")).not.toThrow();
  });

  it("rejects arbitrary or backward job transitions", () => {
    expect(() => assertTransition("job", "Completed", "In Progress")).toThrow(/Invalid job transition/);
  });

  it("prevents a schedule decision from being changed after approval", () => {
    expect(() => assertTransition("scheduleRequest", "Approved", "Rejected")).toThrow(/Invalid scheduleRequest transition/);
  });
});
