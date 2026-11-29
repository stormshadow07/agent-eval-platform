import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger, PipeTransform } from '@nestjs/common';
import type { Response } from 'express';
import type { ZodTypeAny, z } from 'zod';
import type { ApiErrorBody } from '@evals/shared';

export class AppError extends HttpException {
  constructor(
    status: HttpStatus,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message, status);
  }
}
export const notFound = (what: string, id: string) => new AppError(HttpStatus.NOT_FOUND, 'NOT_FOUND', `${what} ${id} not found`);
export const conflict = (message: string) => new AppError(HttpStatus.CONFLICT, 'CONFLICT', message);

/** Validates a body or query with a zod schema from @evals/shared and returns the parsed value. */
export class ZodPipe<S extends ZodTypeAny> implements PipeTransform<unknown, z.output<S>> {
  constructor(private readonly schema: S) {}
  transform(value: unknown): z.output<S> {
    const r = this.schema.safeParse(value ?? {});
    if (!r.success)
      throw new AppError(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_FAILED',
        'Request validation failed',
        r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    return r.data;
  }
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('ErrorFilter');
  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    let body: ApiErrorBody;
    if (exception instanceof AppError) {
      body = {
        statusCode: exception.getStatus(),
        error: { code: exception.code, message: exception.message, ...(exception.details !== undefined && { details: exception.details }) },
      };
    } else if (exception instanceof HttpException) {
      const status = exception.getStatus();
      body = { statusCode: status, error: { code: HttpStatus[status] ?? 'HTTP_ERROR', message: exception.message } };
    } else {
      this.log.error(exception instanceof Error ? (exception.stack ?? exception.message) : String(exception));
      body = { statusCode: 500, error: { code: 'INTERNAL', message: 'Internal server error' } };
    }
    res.status(body.statusCode).json(body);
  }
}
