import crypto from "node:crypto";
import path from "node:path";
import { readFile } from "node:fs/promises";
import compression from "compression";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { env, integrations } from "./config/env.js";
import { prisma } from "./lib/prisma.js";
import { authRouter } from "./routes/auth.js";
import { publicRouter } from "./routes/public.js";
import { quoteRouter } from "./routes/quotes.js";
import { bookingRouter } from "./routes/bookings.js";
import { clientRouter } from "./routes/client.js";
import { adminRouter } from "./routes/admin.js";
import { cleanerRouter } from "./routes/cleaner.js";
import { errorHandler, notFound } from "./middleware/error.js";
import type { IdentityVerifier } from "./middleware/auth.js";
import { cmsPath, cmsSlug } from "./domain/cms-content.js";
import { editorialSitemap, publicEntry, publicEntryHtml } from "./services/cms-service.js";
import { publicBookingRouter } from "./routes/online-bookings.js";

export function createApp(options: { identityVerifier?: IdentityVerifier } = {}) {
  const app = express();
  if (options.identityVerifier && env.NODE_ENV !== "test") throw new Error("Alternate identity verification is reserved for tests.");
  app.disable("x-powered-by");
  if (env.TRUST_PROXY) app.set("trust proxy", 1);
  app.use((request, response, next) => {
    response.locals.identityVerifier = options.identityVerifier;
    response.locals.requestId = request.header("x-request-id")?.slice(0, 100) || crypto.randomUUID();
    response.setHeader("x-request-id", response.locals.requestId);
    next();
  });
  app.use(pinoHttp({
    autoLogging: env.NODE_ENV !== "test",
    redact: ["req.headers.authorization", "req.headers.cookie", "req.body.password", "req.body.accessNotes", "req.body.signaturePath", "req.body.latitude", "req.body.longitude"],
    customProps: (_request, response) => ({ requestId: response.getHeader("x-request-id") })
  }));
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        upgradeInsecureRequests: env.NODE_ENV === "production" ? [] : null,
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "blob:", ...(integrations.googleReviews ? ["https://*.googleusercontent.com", "https://*.gstatic.com"] : [])],
        mediaSrc: ["'self'", "blob:"],
        connectSrc: ["'self'", ...(env.SUPABASE_URL
          ? [new URL(env.SUPABASE_URL).origin, new URL(env.SUPABASE_URL).origin.replace(/^http/, "ws")]
          : [])],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"]
      }
    },
    crossOriginEmbedderPolicy: false
  }));
  app.use(cors({ origin: new URL(env.APP_BASE_URL).origin, credentials: false, methods: ["GET", "POST", "PUT", "PATCH", "DELETE"] }));
  app.use(compression());
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: false, limit: "100kb" }));
  app.use("/api", (_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    next();
  });

  app.get("/health", async (_request, response) => {
    await prisma.$queryRaw`SELECT 1 AS healthy`;
    response.json({ status: "healthy", database: "connected", timestamp: new Date().toISOString() });
  });

  app.use("/api/auth", authRouter);
  app.use("/api/public", publicRouter);
  app.use("/api/quotes", quoteRouter);
  app.use("/api/bookings/online", publicBookingRouter);
  app.use("/api/bookings", bookingRouter);
  app.use("/api/client", clientRouter);
  app.use("/api/admin", adminRouter);
  app.use("/api/cleaner", cleanerRouter);
  app.get("/vendor/supabase.js", (_request, response) => {
    response.sendFile(path.resolve("node_modules", "@supabase", "supabase-js", "dist", "umd", "supabase.js"));
  });
  app.get("/vendor/bootstrap-utilities.min.css", (_request, response) => {
    response.sendFile(path.resolve("node_modules", "bootstrap", "dist", "css", "bootstrap-utilities.min.css"));
  });
  app.get("/vendor/bootstrap.bundle.min.js", (_request, response) => {
    response.sendFile(path.resolve("node_modules", "bootstrap", "dist", "js", "bootstrap.bundle.min.js"));
  });

  const publicRoot = path.resolve("public");
  const origin = new URL(env.APP_BASE_URL).origin;
  const seoFiles = [
    "index.html", "book.html", "robots.txt", "sitemap.xml",
    "services/commercial-office-cleaning.html", "services/residential-deep-cleaning.html",
    "services/move-in-move-out.html", "services/specialized-add-ons.html"
  ];
  for (const file of seoFiles) {
    const routes = [`/${file}`];
    if (file === "index.html") routes.push("/");
    if (file === "book.html") routes.push("/book");
    if (file.startsWith("services/")) routes.push(`/${file.slice(0, -5)}`);
    app.get(routes, async (_request, response) => {
      const content = await readFile(path.join(publicRoot, file), "utf8");
      const hosted = content.replaceAll("http://localhost:3000", () => origin);
      if (file === "sitemap.xml") {
        const editorial = await editorialSitemap(origin);
        response.setHeader("Cache-Control", "no-store");
        response.type("xml").send(hosted.replace("</urlset>", editorial + "</urlset>"));
      } else response.type(path.extname(file)).send(hosted);
    });
  }
  for (const kind of ["Page", "Post"] as const) {
    app.get(cmsPath(kind, ":slug"), async (request, response, next) => {
      const slug = cmsSlug.safeParse(request.params.slug);
      const page = slug.success ? await publicEntry(kind, slug.data) : undefined;
      if (!page) return next();
      response.setHeader("Cache-Control", "no-store");
      if (page.slug !== slug.data) {
        response.redirect(302, cmsPath(kind, page.slug));
        return;
      }
      response.type("html").send(publicEntryHtml(kind, page));
    });
  }
  app.use(express.static(publicRoot, {
    maxAge: env.NODE_ENV === "production" ? "1h" : 0,
    extensions: ["html"],
    setHeaders(response, filePath) {
      if (["portal.html", "portal.js"].includes(path.basename(filePath))) {
        response.setHeader("Cache-Control", "no-cache");
      }
    }
  }));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
