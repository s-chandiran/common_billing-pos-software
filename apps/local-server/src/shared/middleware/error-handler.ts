import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { DomainError } from '@retail-pos/domain-core';
import { AppError } from '../errors/app-error.js';

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler(errorHandler);
}

function errorHandler(
  error: FastifyError | Error,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  const requestId = request.id;

  if (error instanceof ZodError) {
    reply.status(400).send({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid request',
        details: error.flatten(),
      },
      requestId,
    });
    return;
  }

  if (error instanceof AppError) {
    reply.status(error.statusCode).send({
      success: false,
      error: {
        code: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
      requestId,
    });
    return;
  }

  if (error instanceof DomainError) {
    const statusMap: Record<string, number> = {
      VALIDATION_ERROR: 400,
      UNAUTHORIZED: 401,
      FORBIDDEN: 403,
      NOT_FOUND: 404,
      CONFLICT: 409,
      INSUFFICIENT_STOCK: 422,
      PRODUCT_EXPIRED: 422,
      DUPLICATE_TRANSACTION: 409,
      TENANT_DISABLED: 403,
      NO_LICENSE: 403,
      LICENSE_REVOKED: 403,
      LICENSE_EXPIRED: 403,
      LICENSE_INVALID: 403,
      SYSTEM_TENANT_PROTECTED: 409,
      ALREADY_LOGGED_IN: 409,
      AMBIGUOUS_USER_SHOP: 500,
    };
    reply.status(statusMap[error.code] ?? 500).send({
      success: false,
      error: {
        code: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
      requestId,
    });
    return;
  }

  // A plain FastifyError (e.g. FST_ERR_CTP_EMPTY_JSON_BODY from the body
  // parser, before any route handler runs) already carries its own 4xx
  // statusCode and a real message — don't flatten it into an opaque 500.
  const fastifyStatus = 'statusCode' in error ? error.statusCode : undefined;
  if (fastifyStatus != null && fastifyStatus >= 400 && fastifyStatus < 500) {
    reply.status(fastifyStatus).send({
      success: false,
      error: { code: 'code' in error && typeof error.code === 'string' ? error.code : 'VALIDATION_ERROR', message: error.message },
      requestId,
    });
    return;
  }

  request.log.error({ err: error, requestId }, 'Unhandled error');
  reply.status(500).send({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' },
    requestId,
  });
}
