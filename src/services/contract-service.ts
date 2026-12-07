import { createHash, randomUUID } from "node:crypto";
import type { Contract } from "@prisma/client";
import { env } from "../config/env.js";
import { HttpError } from "../lib/http-error.js";
import { brandedPdfHeading, renderPdf } from "./pdf-service.js";
import { privateSupabase } from "./supabase-service.js";

export const signerConsent = "I consent to using an electronic signature and agree to this contract's terms.";

export async function storeExecutedContract(
  contract: Pick<Contract, "id" | "reference" | "templateVersion" | "renderedBody">,
  signatureData: string,
  signer: { name: string; email: string; signedAt: Date },
  namespace: "contracts" | "staff-agreements" = "contracts"
) {
  const bucket = privateSupabase().storage.from(env.SUPABASE_STORAGE_BUCKET);
  const signature = Buffer.from(signatureData.slice("data:image/png;base64,".length), "base64");
  const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (signature.length < 64 || !signature.subarray(0, 8).equals(pngHeader)
      || signature.readUInt32BE(16) > 1024 || signature.readUInt32BE(20) > 512) {
    throw new HttpError(422, "Please provide a signature captured on the form.", "INVALID_SIGNATURE");
  }
  let pdf: Buffer;
  try {
    pdf = await renderPdf(`Executed contract ${contract.reference}`, (document) => {
      brandedPdfHeading(document, `Agreement ${contract.reference}`, `Signed agreement | Version ${contract.templateVersion}`);
      document.fontSize(11).fillColor("#152f38").text(contract.renderedBody);
      document.moveDown(2).fontSize(11).text(signerConsent);
      document.moveDown().text(`${signer.name} (${signer.email})`).text(signer.signedAt.toISOString());
      document.moveDown().image(signature, { fit: [215, 100] });
    });
  } catch {
    throw new HttpError(422, "The signature could not be read.", "INVALID_SIGNATURE");
  }
  const prefix = `${namespace}/${contract.id}/${randomUUID()}`;
  const signaturePath = `${prefix}/signature.png`;
  const executedDocumentPath = `${prefix}/agreement.pdf`;
  const signatureUpload = await bucket.upload(signaturePath, signature, { contentType: "image/png", upsert: false });
  if (signatureUpload.error) throw new HttpError(502, "The signature could not be stored.", "STORAGE_PROVIDER_ERROR");
  const documentUpload = await bucket.upload(executedDocumentPath, pdf, { contentType: "application/pdf", upsert: false });
  if (documentUpload.error) {
    await bucket.remove([signaturePath]);
    throw new HttpError(502, "The executed agreement could not be stored.", "STORAGE_PROVIDER_ERROR");
  }
  return {
    signaturePath, executedDocumentPath,
    documentHash: createHash("sha256").update(pdf).digest("hex")
  };
}
