import PDFDocument from "pdfkit";
import path from "node:path";
import { env } from "../config/env.js";

type Render = (document: PDFKit.PDFDocument) => void;

export function brandedPdfHeading(document: PDFKit.PDFDocument, title: string, category = env.BUSINESS_NAME) {
  document.image(path.resolve("public", "sterling-logo.jpg"), 54, 38, { width: 102 });
  document.fontSize(10).fillColor("#425e72").text(category, 174, 66);
  document.fontSize(16).fillColor("#143f60").text(title, 174, 86, { width: 380 });
  document.x = 54;
  document.y = Math.max(151, document.y + 15);
}

export function renderPdf(title: string, render: Render): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ margin: 54, size: "LETTER", info: { Title: title, Author: env.BUSINESS_NAME } });
    const chunks: Buffer[] = [];
    document.on("data", (chunk) => chunks.push(chunk));
    document.on("error", reject);
    document.on("end", () => resolve(Buffer.concat(chunks)));
    render(document);
    document.end();
  });
}

export function createQuotePdf(quote: {
  reference: string;
  contactName: string;
  serviceType: string;
  serviceLevel: string;
  frequency: string;
  subtotal: unknown;
  discount: unknown;
  tax: unknown;
  total: unknown;
  currency: string;
  expiresAt: Date;
}, items: Array<{ description: string; quantity: unknown; unitPrice: unknown; amount: unknown }>): Promise<Buffer> {
  return renderPdf(`Quote ${quote.reference}`, (document) => {
    brandedPdfHeading(document, `Estimate ${quote.reference}`, "Professional cleaning proposal");
    document.fontSize(10).fillColor("#344b54").text(`Prepared for: ${quote.contactName}`);
    document.text(`Service: ${quote.serviceType} · ${quote.serviceLevel} · ${quote.frequency}`);
    document.text(`Valid through: ${quote.expiresAt.toLocaleDateString("en-US")}`);
    document.moveDown();
    const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: quote.currency });
    document.fontSize(10).fillColor("#425e72");
    for (const item of items) {
      const top = document.y;
      document.text(item.description, 54, top, { width: 280 });
      const bottom = document.y;
      const rate = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 }).format(Number(item.unitPrice));
      document.text(`${Number(item.quantity)} × ${rate}`, 340, top, { align: "right", width: 125 });
      document.text(currency.format(Number(item.amount)), 470, top, { align: "right", width: 88 });
      document.x = 54;
      document.y = Math.max(bottom, document.y) + 7;
    }
    document.moveDown().strokeColor("#cbd8dc").moveTo(54, document.y).lineTo(558, document.y).stroke().moveDown();
    document.text(`Subtotal: ${currency.format(Number(quote.subtotal))}`, { align: "right" });
    document.text(`Discount: ${currency.format(-Number(quote.discount) || 0)}`, { align: "right" });
    document.text(`Tax: ${currency.format(Number(quote.tax))}`, { align: "right" });
    document.fontSize(14).fillColor("#0a7767").text(`Estimated total: ${currency.format(Number(quote.total))}`, { align: "right" });
    document.moveDown(2).fontSize(9).fillColor("#5b6b72").text("This estimate is based on the information supplied and may be adjusted after an on-site assessment. Booking does not require immediate online payment authorization.");
  });
}
