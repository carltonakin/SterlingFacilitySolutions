export interface LedgerInput {
  total: number;
  dueAt: Date;
  allocations: number[];
  credits: number[];
  now?: Date;
}

export function deriveInvoiceBalance(input: LedgerInput) {
  const paid = input.allocations.reduce((sum, value) => sum + value, 0);
  const credits = input.credits.reduce((sum, value) => sum + value, 0);
  const balance = Math.max(0, Math.round((input.total - paid - credits) * 100) / 100);
  const overdue = balance > 0 && input.dueAt.getTime() < (input.now ?? new Date()).getTime();
  const status = balance === 0 ? "Paid" : paid + credits > 0 ? "Partially Paid" : "Unpaid";
  return { paid, credits, balance, status, overdue };
}
