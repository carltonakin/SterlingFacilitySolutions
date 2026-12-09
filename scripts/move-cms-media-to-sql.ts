import { createHash } from "node:crypto";
import { env, integrations } from "../src/config/env.js";
import { prisma } from "../src/lib/prisma.js";
import { lockCms } from "../src/services/cms-service.js";
import { writeCmsMediaFile } from "../src/services/cms-storage.js";
import { privateSupabase } from "../src/services/supabase-service.js";

async function moveLegacyMedia() {
  const assets = await prisma.cmsMedia.findMany({
    where: { objectPath: { startsWith: "cms/" } },
    select: { id: true, objectPath: true, thumbnailPath: true, imageBytes: true, updatedAt: true }
  });
  if (!assets.length) {
    console.log("No Media Library uploads remain in Supabase.");
    return;
  }
  if (!integrations.supabase) {
    console.error(`${assets.length} Media Library items still need the legacy Supabase connection for copying.`);
    process.exitCode = 1;
    return;
  }
  const bucket = privateSupabase({ largeTransfer: true }).storage.from(env.SUPABASE_STORAGE_BUCKET);
  let moved = 0;
  for (const asset of assets) {
    try {
      const objectPath = asset.objectPath!;
      const legacyPaths = [...new Set([objectPath, asset.thumbnailPath].filter((key): key is string => Boolean(key)))];
      const files = await Promise.all(legacyPaths.map(async (key) => {
        const sqlPath = "sql/" + key;
        if (!key.startsWith("cms/") || sqlPath.length > 200) throw new Error("Unexpected storage path.");
        const { data, error } = await bucket.download(key);
        if (error || !data?.size) throw new Error("The legacy file could not be read.");
        if (key === objectPath && asset.imageBytes != null && asset.imageBytes !== data.size) {
          throw new Error("The legacy file size differs from its Media Library record.");
        }
        const bytes = new Uint8Array(await data.arrayBuffer());
        return { sqlPath, bytes };
      }));
      await prisma.$transaction(async (tx) => {
        for (const file of files) {
          await writeCmsMediaFile(tx, asset.id, file.sqlPath, file.bytes);
          const [stored] = await tx.$queryRaw<Array<{ hash: Uint8Array }>>`
            SELECT HASHBYTES('SHA2_256', [bytes]) AS [hash]
            FROM [dbo].[cms_media_files] WHERE [object_path] = ${file.sqlPath}
          `;
          const expected = createHash("sha256").update(file.bytes).digest();
          if (!stored || !expected.equals(stored.hash)) throw new Error("The SQL copy failed verification.");
        }
        await lockCms(tx);
        const updated = await tx.cmsMedia.updateMany({
          where: { id: asset.id, objectPath, updatedAt: asset.updatedAt },
          data: { objectPath: "sql/" + objectPath, thumbnailPath: asset.thumbnailPath ? "sql/" + asset.thumbnailPath : null }
        });
        if (updated.count !== 1) throw new Error("The item changed during copying.");
      }, { maxWait: 15_000, timeout: 120_000 });
      moved++;
    } catch {
      console.error(`Media item ${asset.id} could not be copied. Its legacy storage reference was kept.`);
    }
  }
  console.log(`Moved ${moved} of ${assets.length} Media Library items to SQL Server.`);
  if (moved !== assets.length) process.exitCode = 1;
}

moveLegacyMedia().catch(() => {
  console.error("The Media Library copy could not start. Check the SQL Server connection and apply the schema migrations.");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
