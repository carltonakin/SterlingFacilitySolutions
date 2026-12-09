import type { Prisma } from "@prisma/client";
import { HttpError } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";

export const sqlCmsMediaPrefix = "sql/cms/";
const chunkBytes = 2 * 1024 * 1024;

export async function writeCmsMediaFile(tx: Prisma.TransactionClient, mediaId: string, objectPath: string, bytes: Uint8Array) {
  await tx.cmsMediaFile.create({
    data: { mediaId, objectPath, byteLength: bytes.length, bytes: new Uint8Array(bytes.subarray(0, chunkBytes)) },
    select: { objectPath: true }
  });
  // Bound each SQL parameter even when the caller uploads a 100 MiB clip.
  for (let offset = chunkBytes; offset < bytes.length; offset += chunkBytes) {
    const chunk = bytes.subarray(offset, offset + chunkBytes);
    const changed = await tx.$executeRaw`
      UPDATE [dbo].[cms_media_files] SET [bytes].WRITE(${chunk}, NULL, 0) WHERE [object_path] = ${objectPath}
    `;
    if (changed !== 1) throw new Error("The media file could not be written.");
  }
}

export async function* readCmsMediaFile(objectPath: string, start: number, end: number) {
  for (let offset = start; offset <= end; offset += chunkBytes) {
    const length = Math.min(chunkBytes, end - offset + 1);
    const [row] = await prisma.$queryRaw<Array<{ bytes: Uint8Array }>>`
      SELECT SUBSTRING([bytes], ${offset + 1}, ${length}) AS [bytes]
      FROM [dbo].[cms_media_files] WHERE [object_path] = ${objectPath}
    `;
    if (row?.bytes.length !== length) {
      throw new HttpError(502, "The media file is temporarily unavailable.", "MEDIA_FILE_UNAVAILABLE");
    }
    // Use a Buffer view so the HTTP stream treats every chunk as binary.
    yield Buffer.from(row.bytes.buffer, row.bytes.byteOffset, row.bytes.byteLength);
  }
}
