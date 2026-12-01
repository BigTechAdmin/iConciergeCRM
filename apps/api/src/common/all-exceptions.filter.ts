import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Response } from 'express';

/**
 * Global exception filter. NestJS's own HttpExceptions (BadRequest, Forbidden,
 * NotFound, …) carry user-safe messages, so they pass through unchanged. Any
 * OTHER error (an unhandled bug, a raw Postgres driver error, …) is logged in
 * full server-side but returned to the client as a generic 500 — so internal
 * detail (SQL fragments, table/column names, stack traces) can never leak to a
 * caller probing the API.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<any>();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      res.status(status).json(exception.getResponse());
      return;
    }

    this.logger.error(`Unhandled error on ${req?.method} ${req?.url}: ${(exception as any)?.message}`, (exception as any)?.stack);

    /* ====================================================================
     * THREE FAILURES THAT ARE NOT "SOMETHING WENT WRONG", BECAUSE THE OFFICER
     * CAN DO SOMETHING ABOUT ALL THREE.
     *
     * The generic message below is the right answer for a genuinely unexpected
     * fault: there is nothing useful to say and pretending otherwise is worse.
     * It was also the answer to these, and for each of them "please try again"
     * guarantees an identical second failure.
     * ================================================================== */
    const e: any = exception || {};
    const msg = String(e.message || '');

    // 1. A body past the 30 MB limit. body-parser carries status 413 but is not
    //    an HttpException, so it fell through to the generic 500 - which is what
    //    an officer attaching a scanned plan set is told.
    if (e.status === 413 || e.statusCode === 413 || e.type === 'entity.too.large') {
      res.status(HttpStatus.PAYLOAD_TOO_LARGE).json({
        statusCode: HttpStatus.PAYLOAD_TOO_LARGE,
        message: 'That file is too large to upload in one go. iConciergeCRM accepts about 22 MB at a time — '
          + 'attach a smaller file, or split a large scan into parts.',
        error: 'Payload Too Large',
      });
      return;
    }

    // 2. The database is not there. `ECONNREFUSED` on 5432, a terminated
    //    connection, a shut-down server. "Please try again" is wrong; "start
    //    PostgreSQL" is right, and it is the single most likely fault on a
    //    council's own server.
    if (e.code === 'ECONNREFUSED' || e.code === 'ENOTFOUND' || e.code === '57P03' || e.code === '57P01'
      || /ECONNREFUSED|Connection terminated|terminating connection|the database system is/i.test(msg)) {
      res.status(HttpStatus.SERVICE_UNAVAILABLE).json({
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        message: 'iConciergeCRM cannot reach its database. Check that the PostgreSQL service is running on this '
          + 'server (Services → postgresql-x64-16), then try again. Nothing has been lost.',
        error: 'Service Unavailable',
      });
      return;
    }

    // 3. A statement that ran out of time. Almost always a report or a run over
    //    more data than the screen expected, and the answer is to narrow it.
    if (e.code === '57014' || /statement timeout|canceling statement/i.test(msg)) {
      res.status(HttpStatus.GATEWAY_TIMEOUT).json({
        statusCode: HttpStatus.GATEWAY_TIMEOUT,
        message: 'That took too long and was stopped before it finished. Narrow the dates or the filters '
          + 'and try again; if it is a whole-of-council run, do it outside business hours.',
        error: 'Gateway Timeout',
      });
      return;
    }

    /* 4. A VALUE THE DATABASE CANNOT EVEN READ as the type of the column it
     *    would be compared against — Postgres 22P02, `invalid input syntax for
     *    type uuid`. In practice this is an IDENTIFIER IN A URL: a stale link out
     *    of an old notification, a deep link whose id was cut short, an app that
     *    passed an empty string, a person editing the address bar.
     *
     *    It is not a fault. Nothing is broken and nothing was lost, and "please
     *    try again" guarantees an identical second failure — but it was answered
     *    with the generic 500, which on a phone reads as the council's system
     *    being down, and that is a phone call. Eleven of the twenty-nine resident
     *    routes that take an id answered that way, among them a rate receipt, a
     *    permit, a property's bin collections and a service request. The other
     *    eighteen already answered cleanly, so the standard existed and these
     *    were the ones that missed it.
     *
     *    400 rather than 404, deliberately: the server cannot say the record does
     *    not exist, because it never got as far as looking. What it can say is
     *    that what it was handed is not an identifier, which is true, and the
     *    sentence is written for the resident who will read it rather than for
     *    whoever typed the URL. */
    if (e.code === '22P02' || /invalid input syntax for type (uuid|integer|numeric|bigint|date|timestamp)/i.test(msg)) {
      res.status(HttpStatus.BAD_REQUEST).json({
        statusCode: HttpStatus.BAD_REQUEST,
        message: 'That link does not point at anything we can open. It may be an old one, or it may have been '
          + 'cut short on the way. Go back and open it from the list instead.',
        error: 'Bad Request',
      });
      return;
    }

    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Something went wrong. Please try again, or contact support if it persists.',
      error: 'Internal Server Error',
    });
  }
}
