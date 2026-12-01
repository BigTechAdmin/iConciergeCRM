import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { RequestContextMiddleware } from './request-context';

/**
 * Carries the request-correlation middleware.
 *
 * It is a module rather than an `app.use(...)` in main.ts on purpose: the
 * bootstrap file is the one place a council operator is most likely to have
 * local edits, and this needs no access to anything main.ts holds. The one line
 * main.ts DOES need is the logger itself (`createFileLogger()`), because a
 * logger has to exist before the application does.
 *
 * With no LOG_DIR configured the middleware short-circuits on its first line, so
 * registering this module costs one function call per request and changes
 * nothing else.
 */
@Module({})
export class LoggingModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes('*');
  }
}
