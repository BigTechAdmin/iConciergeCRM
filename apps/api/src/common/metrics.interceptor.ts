import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { MetricsService } from './metrics.service';
import { resolveCouncilCode } from './council.decorator';

/**
 * Times every request and records it against a bounded route label.
 *
 * The label is `Controller.handler`, never the URL path — a URL contains ids, and
 * one metric series per service-request id would be a memory leak wearing a
 * monitoring costume.
 *
 * Cost is a Date.now() pair and a map lookup, which is immaterial next to the
 * database work in any real handler.
 */
@Injectable()
export class MetricsInterceptor implements NestInterceptor {
  constructor(private readonly metrics: MetricsService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
    if (ctx.getType() !== 'http') return next.handle();
    const started = Date.now();
    const route = `${ctx.getClass().name}.${ctx.getHandler().name}`;
    const council = resolveCouncilCode(ctx.switchToHttp().getRequest());
    const record = (isError: boolean) => {
      const ms = Date.now() - started;
      this.metrics.observe(route, ms, isError);
      if (council) this.metrics.observeFor(council, route, ms, isError);
    };
    return next.handle().pipe(tap({
      next: () => record(false),
      error: () => record(true),
    }));
  }
}
