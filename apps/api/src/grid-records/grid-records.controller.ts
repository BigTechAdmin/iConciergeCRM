import { BadRequestException, ConflictException, Controller, Delete, ForbiddenException, Get, Module, NotFoundException, Param } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { Perms } from '../common/perms.decorator';
import { hasPermission } from '../auth/auth.decorators';
import { TenantService } from '../database/tenant.service';
import { RECORD_RULES } from './record-rules';

/* =============================================================================
 * VIEW, EDIT AND DELETE ON EVERY REGISTER (build 53, Changes v16)
 *
 * Every grid already views a record (build 51). Registers listed in
 * record-rules.ts also offer Edit, which opens the record where it is changed,
 * and Delete, each only to a role that holds the permission named there.
 *
 * Delete is careful by construction:
 *  - the table comes from the server's own list, never from the browser;
 *  - it runs as the signed-in officer, so the audit trail records who did it;
 *  - a record other records still point at is NOT deleted: where the table has
 *    an active switch it is switched off instead (and says so), otherwise the
 *    officer is told what still uses it;
 *  - ledger, payment, rates, payroll and other statutory records are not on the
 *    list at all, and keep their own reverse, cancel or void actions.
 * ========================================================================== */
@Controller('api/grid-records')
export class GridRecordsController {
  constructor(private readonly tenant: TenantService) {}

  /** For each listed grid, whether this officer may edit and delete its rows. */
  @Get('actions')
  actions(@Perms() perms: string[]) {
    return Object.entries(RECORD_RULES).map(([grid, r]) => ({ grid, edit: hasPermission(perms, r.edit), delete: hasPermission(perms, r.del) }));
  }

  @Delete(':grid/:id')
  async remove(@Council() council: string, @ActingUser() user: string | null, @Perms() perms: string[], @Param('grid') grid: string, @Param('id') id: string) {
    const rule = RECORD_RULES[grid];
    if (!rule) throw new NotFoundException('Records in this list are not deleted from here. Use the actions on the record itself.');
    if (!hasPermission(perms, rule.del)) throw new ForbiddenException('Your role does not allow deleting these records.');
    if (!/^[0-9a-zA-Z-]{1,64}$/.test(String(id || ''))) throw new BadRequestException('That is not a record in this list.');
    const table = `property.${rule.table}`;
    return this.tenant.withUser(council, user, async (c) => {
      const cols = new Set((await c.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='property' AND table_name=$1`, [rule.table])).rows.map((r: any) => r.column_name));
      if (!cols.has('id')) throw new BadRequestException('Records in this list are not deleted from here.');
      await c.query('SAVEPOINT rec_del');
      try {
        const r = await c.query(`DELETE FROM ${table} WHERE id::text = $1`, [id]);
        if (!r.rowCount) { await c.query('RELEASE SAVEPOINT rec_del'); throw new NotFoundException('That record is no longer there: somebody may have deleted it already.'); }
        await c.query('RELEASE SAVEPOINT rec_del');
        return { deleted: true, message: 'Deleted.' };
      } catch (e: any) {
        if (e instanceof NotFoundException) throw e;
        await c.query('ROLLBACK TO SAVEPOINT rec_del');
        if (e?.code === '23503') {
          const by = String(e?.table || '').replace(/_/g, ' ');
          if (cols.has('is_active')) {
            await c.query(`UPDATE ${table} SET is_active=false${cols.has('updated_at') ? ', updated_at=now()' : ''} WHERE id::text=$1`, [id]);
            return { deleted: false, switchedOff: true, message: `Other records still use this one${by ? ` (${by})` : ''}, so it was switched off rather than deleted. It is kept for history and no longer offered.` };
          }
          throw new ConflictException(`Other records still use this one${by ? ` (${by})` : ''}, so it cannot be deleted. Close, cancel or replace it from the record itself instead.`);
        }
        if (e?.code === '22P02') throw new BadRequestException('That is not a record in this list.');
        throw new ConflictException(`It could not be deleted: ${String(e?.message || e).slice(0, 200)}`);
      }
    });
  }
}

@Module({ controllers: [GridRecordsController] })
export class GridRecordsModule {}
