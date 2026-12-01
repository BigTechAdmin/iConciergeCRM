import { Injectable, Logger } from '@nestjs/common';

export type JobHandler = (ctx: { council: string; payload: any; attempt: number }) => Promise<any>;

/**
 * Where queue names are bound to the code that runs them.
 *
 * A registry rather than direct wiring so the worker does not have to import
 * every feature module (which would make the dependency graph circular the
 * moment a feature wants to enqueue its own work). Feature modules register on
 * init; the worker only ever asks "what queues exist" and "run this one".
 */
@Injectable()
export class JobRegistry {
  private readonly log = new Logger('JobRegistry');
  private readonly handlers = new Map<string, JobHandler>();

  register(queue: string, handler: JobHandler): void {
    if (this.handlers.has(queue)) {
      this.log.warn(`Handler for queue '${queue}' was registered twice — the later one wins.`);
    }
    this.handlers.set(queue, handler);
  }

  get(queue: string): JobHandler | undefined { return this.handlers.get(queue); }

  queues(): string[] { return [...this.handlers.keys()]; }
}
