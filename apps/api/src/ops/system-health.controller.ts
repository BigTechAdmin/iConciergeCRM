import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ActingUser } from '../common/acting-user.decorator';
import { Council } from '../common/council.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { WatchdogService } from './watchdog.service';

/**
 * Administration → System Health.
 *
 * The screen behind this is what a council looks at when somebody says "is it
 * working?", and it is deliberately the one place that answers the question
 * without needing anything else to work: no Prometheus, no scraper, no mail
 * server, no internet. That last point is the whole reason it exists — when the
 * broken thing is email, the alert cannot be emailed, so it has to be somewhere
 * a person can see.
 *
 * ## The permission
 *
 * `admin.health`, its own string rather than `admin.config`. The two audiences
 * are genuinely different: the person who should see whether backups are running
 * and whether the queue is stuck is an IT contact or a duty officer, and giving
 * them the ability to rewrite the council's configuration in order to look at a
 * status page would be the wrong trade. It is offered in the role editor beside
 * "User & role administration" and "System configuration"; the System
 * Administrator role holds '*' and therefore already has it.
 *
 * Everything here is read-only except "Run checks now", which only makes the
 * next scheduled evaluation happen sooner.
 */
@Controller('api/ops')
export class SystemHealthController {
  constructor(private readonly watchdog: WatchdogService) {}

  /** The full picture: every check, the backup, the queue, alert delivery, the
   *  log file and the build. One call, because the screen shows it as one page. */
  @Get('health')
  @RequirePermission('admin.health')
  health(@Council() council: string) {
    return this.watchdog.health(council);
  }

  /**
   * Evaluate now rather than waiting for the next maintenance tick.
   *
   * It runs the ordinary pass, cool-down and all: a manual run cannot be used to
   * force a duplicate alert, and if it discovers a genuine new failure it will
   * (correctly) send one.
   */
  @Post('health/run')
  @RequirePermission('admin.health')
  async run(@Council() council: string) {
    await this.watchdog.runFor(council).catch(() => undefined);
    return this.watchdog.health(council);
  }

  /* Build 51 (Changes v14): an administrator clears the page before go-live.
     A failing check is acknowledged with its reason (it shows red again if it
     recovers and fails afresh, or after the days given); dead letters are set
     aside with the reason, or put back in the queue once the cause is fixed. */
  @Post('health/acknowledge') @RequirePermission('admin.config')
  acknowledge(@Council() council: string, @ActingUser() u: string | null, @Body() b: any) { return this.watchdog.acknowledge(council, u, String(b?.checkKey || ''), b?.note, b?.days); }
  @Delete('health/acknowledge/:key') @RequirePermission('admin.config')
  unacknowledge(@Council() council: string, @Param('key') key: string) { return this.watchdog.unacknowledge(council, key); }
  @Post('health/dead-letters/dismiss') @RequirePermission('admin.config')
  dismiss(@Council() council: string, @ActingUser() u: string | null, @Body() b: any) { return this.watchdog.dismissDeadLetters(council, u, b || {}); }
  @Post('health/dead-letters/retry') @RequirePermission('admin.config')
  retry(@Council() council: string, @Body() b: any) { return this.watchdog.retryDeadLetters(council, b || {}); }
}
