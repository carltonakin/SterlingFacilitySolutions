import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { deriveInvoiceBalance } from "../domain/finance.js";
import { brandedPdfHeading, renderPdf } from "./pdf-service.js";
import { env } from "../config/env.js";

const formatDate = (value: Date) => new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium", timeZone: env.BUSINESS_TIMEZONE
}).format(value);
const formatMoney = (value: unknown, currency = env.BUSINESS_CURRENCY) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(value));

export async function invoiceBalance(
  invoice: { id: string; dueAt: Date; total: Prisma.Decimal },
  db: Prisma.TransactionClient = prisma
) {
  const [allocations, credits] = await Promise.all([
    db.paymentAllocation.findMany({ where: { invoiceId: invoice.id }, select: { amount: true } }),
    db.creditAdjustment.findMany({ where: { invoiceId: invoice.id }, select: { amount: true } })
  ]);
  return deriveInvoiceBalance({
    total: Number(invoice.total), dueAt: invoice.dueAt,
    allocations: allocations.map(({ amount }) => Number(amount)), credits: credits.map(({ amount }) => Number(amount))
  });
}

export async function statementForClient(clientId: string, from: Date, to: Date) {
  return prisma.$transaction(async (tx) => {
    const before = { lt: from };
    const period = { gte: from, lte: to };
    const [openingInvoices, openingPayments, openingCredits, invoices, payments, credits] = await Promise.all([
      tx.invoice.aggregate({ where: { clientId, issuedAt: before, status: { not: "Void" } }, _sum: { total: true } }),
      tx.payment.aggregate({ where: { clientId, paidAt: before }, _sum: { amount: true } }),
      tx.creditAdjustment.aggregate({ where: { clientId, createdAt: before }, _sum: { amount: true } }),
      tx.invoice.findMany({ where: { clientId, issuedAt: period, status: { not: "Void" } }, orderBy: { issuedAt: "asc" } }),
      tx.payment.findMany({ where: { clientId, paidAt: period }, orderBy: { paidAt: "asc" } }),
      tx.creditAdjustment.findMany({ where: { clientId, createdAt: period }, orderBy: { createdAt: "asc" } })
    ]);
    const openingBalance = new Prisma.Decimal(openingInvoices._sum.total ?? 0)
      .minus(openingPayments._sum.amount ?? 0).minus(openingCredits._sum.amount ?? 0);
    const invoiceTotal = invoices.reduce((sum, row) => sum.plus(row.total), new Prisma.Decimal(0));
    const paymentTotal = payments.reduce((sum, row) => sum.plus(row.amount), new Prisma.Decimal(0));
    const creditTotal = credits.reduce((sum, row) => sum.plus(row.amount), new Prisma.Decimal(0));
    return {
      period: { from, to }, openingBalance: openingBalance.toFixed(2),
      invoices, payments, credits,
      closingBalance: openingBalance.plus(invoiceTotal).minus(paymentTotal).minus(creditTotal).toFixed(2)
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function readInvoiceDetails(id: string, clientId?: string) {
  const invoice = await prisma.invoice.findFirst({ where: { id, clientId } });
  if (!invoice) return null;
  const [client, items, balance] = await Promise.all([
    prisma.client.findUniqueOrThrow({ where: { id: invoice.clientId }, select: { name: true } }),
    prisma.invoiceItem.findMany({ where: { invoiceId: invoice.id }, orderBy: { sortOrder: "asc" } }),
    invoiceBalance(invoice)
  ]);
  return { invoice, client, items, balance };
}

export function invoicePdf({ invoice, client, items, balance }: NonNullable<Awaited<ReturnType<typeof readInvoiceDetails>>>) {
  return renderPdf(`Invoice ${invoice.invoiceNumber}`, (document) => {
    const money = (value: unknown) => formatMoney(value, invoice.currency);
    brandedPdfHeading(document, `Invoice ${invoice.invoiceNumber}`);
    document.fontSize(11).text(client.name).text(`Issued ${formatDate(invoice.issuedAt)} | Due ${formatDate(invoice.dueAt)}`);
    document.moveDown();
    for (const item of items) {
      document.text(`${item.description} | ${item.quantity} x ${money(item.unitPrice)} | ${money(item.amount)}`);
    }
    document.moveDown().text(`Subtotal: ${money(invoice.subtotal)}`).text(`Tax: ${money(invoice.tax)}`).text(`Total: ${money(invoice.total)}`);
    document.text(`Payments: ${money(balance.paid)} | Credits: ${money(balance.credits)}`);
    document.fontSize(14).text(`Balance: ${money(balance.balance)}`);
    document.fontSize(10).text(`${balance.status}${balance.overdue ? " | Overdue" : ""}`);
  });
}

export function statementPdf(name: string, statement: Awaited<ReturnType<typeof statementForClient>>) {
  const { period, openingBalance, invoices, payments, credits, closingBalance } = statement;
  return renderPdf("Billing statement", (document) => {
    brandedPdfHeading(document, "Billing statement");
    document.fontSize(11).text(name).text(`${formatDate(period.from)} to ${formatDate(period.to)}`);
    document.moveDown().text(`Opening balance: ${formatMoney(openingBalance)}`);
    const ledger = [
      ...invoices.map((row) => ({ time: row.issuedAt, detail: `Invoice ${row.invoiceNumber}`, amount: row.total, currency: row.currency })),
      ...payments.map((row) => ({ time: row.paidAt, detail: `Manual ${row.status === "Reversal" ? "payment reversal" : "payment"} | ${row.method}`, amount: row.amount.negated(), currency: row.currency })),
      ...credits.map((row) => ({ time: row.createdAt, detail: "Credit", amount: row.amount.negated(), currency: env.BUSINESS_CURRENCY }))
    ].sort((a, b) => a.time.getTime() - b.time.getTime());
    for (const entry of ledger) {
      document.text(`${formatDate(entry.time)} | ${entry.detail} | ${formatMoney(entry.amount, entry.currency)}`);
    }
    document.moveDown().fontSize(14).text(`Closing balance: ${formatMoney(closingBalance)}`);
  });
}
