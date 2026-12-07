import { describe, expect, it } from "vitest";
import { deriveInvoiceBalance } from "../src/domain/finance.js";

describe("invoice balance derivation", () => {
  const dueAt = new Date("2026-01-01T00:00:00Z");
  const now = new Date("2026-02-01T00:00:00Z");

  it("reports unpaid and overdue independently", () => {
    expect(deriveInvoiceBalance({ total: 200, dueAt, allocations: [], credits: [], now })).toEqual({ paid: 0, credits: 0, balance: 200, status: "Unpaid", overdue: true });
  });

  it("supports partial payments and credits", () => {
    expect(deriveInvoiceBalance({ total: 200, dueAt, allocations: [50], credits: [25], now })).toEqual({ paid: 50, credits: 25, balance: 125, status: "Partially Paid", overdue: true });
  });

  it("derives paid status from a zero balance", () => {
    expect(deriveInvoiceBalance({ total: 200, dueAt, allocations: [180], credits: [20], now }).status).toBe("Paid");
  });
});
