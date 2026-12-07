import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import { HttpError } from "../lib/http-error.js";

export const notFound: RequestHandler = (request, _response, next) => {
  next(new HttpError(404, `Route ${request.method} ${request.path} was not found.`, "NOT_FOUND"));
};

export const errorHandler: ErrorRequestHandler = (error, request, response, _next) => {
  if (error?.type === "entity.too.large") {
    response.status(413).json({ error: { code: "UPLOAD_TOO_LARGE", message: "The upload exceeds the allowed size." }, requestId: response.locals.requestId });
    return;
  }
  if (error instanceof ZodError) {
    response.status(400).json({
      error: { code: "VALIDATION_ERROR", message: "The request was not valid.", details: error.flatten() },
      requestId: response.locals.requestId
    });
    return;
  }
  if (error instanceof HttpError) {
    response.status(error.status).json({
      error: { code: error.code, message: error.message, details: error.details },
      requestId: response.locals.requestId
    });
    return;
  }
  request.log?.error?.({ err: error }, "Unhandled request error");
  response.status(500).json({
    error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred." },
    requestId: response.locals.requestId
  });
};
