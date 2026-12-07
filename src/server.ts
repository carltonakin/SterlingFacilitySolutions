import { createServer } from "node:http";
import { env } from "./config/env.js";
import { createApp } from "./app.js";
import { prisma } from "./lib/prisma.js";

const server = createServer(createApp());

const listener = typeof env.PORT === "number"
  ? { port: env.PORT, ...(env.LOCAL_ADMIN_PASSWORD_HASH ? { host: "127.0.0.1" } : {}) }
  : { path: env.PORT };
server.listen(listener, () => {
  console.log(`${env.BUSINESS_NAME} listening on ${env.APP_BASE_URL}`);
});

async function shutdown(signal: string) {
  console.log(`Received ${signal}; shutting down.`);
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
