import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { RangeService } from './range.service';

// The driving range sits alongside Venues (it's a bookable facility), so it
// shares the venue permission module: venue.view to look, venue.edit to change.
@PermModule('venue')
@Controller('api/range')
export class RangeController {
  constructor(private readonly svc: RangeService) {}

  // bays
  @Get('bays') bays(@Council() c: string) { return this.svc.listBays(c); }
  @Post('bays') saveBay(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveBay(c, u || null, b); }
  @Post('bays/:id/status') setStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setBayStatus(c, u || null, id, b?.status); }
  @Delete('bays/:id') delBay(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteBay(c, u || null, id); }

  // products
  @Get('products') products(@Council() c: string) { return this.svc.listProducts(c); }
  @Post('products') saveProduct(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveProduct(c, u || null, b); }
  // No DELETE for a product: the one that was here only set is_active=false,
  // which the Active tick box already does through saveProduct. See the note in
  // RangeService where deleteProduct used to be.

  // config + hours
  @Get('config') config(@Council() c: string) { return this.svc.config(c); }
  @Post('config') saveConfig(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveConfig(c, u || null, b); }
  @Post('hours') saveHours(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveHours(c, u || null, b); }

  // ball accounts + ledger
  @Get('ball-accounts') ballAccounts(@Council() c: string, @Query('q') q?: string) { return this.svc.ballAccounts(c, q); }
  @Get('ball-accounts/:customerId') ballAccount(@Council() c: string, @Param('customerId') customerId: string) { return this.svc.ballAccount(c, customerId); }
  @Post('value-card') purchaseValueCard(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.purchaseValueCard(c, u || null, b); }
  @Post('adjust-balance') adjust(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.adjustBalance(c, u || null, b); }
  @Get('liability') liability(@Council() c: string) { return this.svc.liability(c); }

  // bay board + bookings
  @Get('board') board(@Council() c: string, @Query('date') date?: string) { return this.svc.bayBoard(c, date); }
  @Get('bookings') bookings(@Council() c: string, @Query() q: any) { return this.svc.bookings(c, q); }
  @Post('bookings') createBooking(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createBooking(c, u || null, b); }
  @Post('bookings/:id/check-in') checkIn(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.checkIn(c, u || null, id); }
  @Post('bookings/:id/no-show') noShow(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.noShow(c, u || null, id); }
  @Post('bookings/:id/complete') complete(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.complete(c, u || null, id); }
  @Post('bookings/:id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.cancel(c, u || null, id); }
  @Post('bookings/:id/move') move(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.moveBay(c, u || null, id, b?.bayId); }
  @Post('bookings/:id/add-balls') addBalls(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.buyMoreBalls(c, u || null, id, b); }

  // ---------------- phase 2 ----------------
  @Get('summary') summary(@Council() c: string) { return this.svc.phase2Summary(c); }

  // household members
  @Get('members') members(@Council() c: string, @Query('customerId') customerId: string) { return this.svc.listMembers(c, customerId); }
  @Post('members') saveMember(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveMember(c, u || null, b); }
  @Delete('members/:id') delMember(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteMember(c, u || null, id); }

  // coaches + availability
  @Get('coaches') coaches(@Council() c: string) { return this.svc.listCoaches(c); }
  @Post('coaches') saveCoach(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCoach(c, u || null, b); }
  @Post('coaches/:id/status') coachStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setCoachStatus(c, u || null, id, b?.status); }
  @Get('coaches/:id/availability') availability(@Council() c: string, @Param('id') id: string) { return this.svc.listAvailability(c, id); }
  @Post('availability') saveAvailability(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveAvailability(c, u || null, b); }
  @Delete('availability/:id') delAvailability(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteAvailability(c, u || null, id); }

  // lessons
  @Get('lessons') lessons(@Council() c: string, @Query() q: any) { return this.svc.listLessons(c, q); }
  @Post('lessons') createLesson(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createLesson(c, u || null, b); }
  @Post('lessons/:id/complete') completeLesson(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setLessonOutcome(c, u || null, id, 'complete', b?.attendance); }
  @Post('lessons/:id/cancel') cancelLesson(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.setLessonOutcome(c, u || null, id, 'cancel'); }
  @Post('lessons/:id/no-show') noShowLesson(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.setLessonOutcome(c, u || null, id, 'no_show'); }

  // programs + sessions + enrolments
  @Get('programs') programs(@Council() c: string) { return this.svc.listPrograms(c); }
  @Get('programs/:id') program(@Council() c: string, @Param('id') id: string) { return this.svc.program(c, id); }
  @Post('programs') saveProgram(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveProgram(c, u || null, b); }
  @Post('programs/:id/status') programStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setProgramStatus(c, u || null, id, b?.status); }
  @Post('sessions') saveSession(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSession(c, u || null, b); }
  @Delete('sessions/:id') delSession(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteSession(c, u || null, id); }
  @Post('enrolments') enrol(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.enrol(c, u || null, b); }
  @Post('enrolments/:id/status') enrolStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setEnrolmentStatus(c, u || null, id, b?.status); }

  // vouchers
  @Get('vouchers') vouchers(@Council() c: string, @Query('q') q?: string) { return this.svc.listVouchers(c, q); }
  @Post('vouchers') issueVoucher(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.issueVoucher(c, u || null, b); }
  @Post('vouchers/redeem') redeemVoucher(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.redeemVoucher(c, u || null, b); }
  @Post('vouchers/:id/void') voidVoucher(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.voidVoucher(c, u || null, id); }

  // promotions
  @Get('promotions') promotions(@Council() c: string) { return this.svc.listPromotions(c); }
  @Post('promotions') savePromotion(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePromotion(c, u || null, b); }
  @Post('promotions/:id/toggle') togglePromotion(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.togglePromotion(c, u || null, id, b?.active); }
  @Post('promotions/apply') applyPromotion(@Council() c: string, @Body() b: any) { return this.svc.applyPromotion(c, b?.code, Number(b?.subtotal)); }

  // closures + waitlist
  @Get('closures') closures(@Council() c: string) { return this.svc.listClosures(c); }
  @Post('closures') createClosure(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createClosure(c, u || null, b); }
  @Delete('closures/:id') delClosure(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteClosure(c, u || null, id); }
  @Get('waitlist') waitlist(@Council() c: string, @Query('date') date?: string) { return this.svc.listWaitlist(c, date); }
  @Post('waitlist') joinWaitlist(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.joinWaitlist(c, u || null, b); }
  @Post('waitlist/:id/offer') offerWaitlist(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.offerWaitlist(c, u || null, id, Number(b?.hours) || 4); }
  @Post('waitlist/:id/status') waitlistStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setWaitlistStatus(c, u || null, id, b?.status); }

  // devices
  @Get('devices') devices(@Council() c: string) { return this.svc.listDevices(c); }
  @Post('devices') saveDevice(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveDevice(c, u || null, b); }
  @Post('devices/heartbeat') heartbeat(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.heartbeat(c, u || null, b); }
  @Delete('devices/:id') delDevice(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteDevice(c, u || null, id); }

  // notifications
  @Get('notification-templates') templates(@Council() c: string) { return this.svc.listTemplates(c); }
  @Post('notification-templates') saveTemplate(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveTemplate(c, u || null, b); }
  @Get('notifications') notifications(@Council() c: string, @Query('limit') limit?: string) { return this.svc.listNotifications(c, Number(limit) || 100); }
  @Post('notifications/send') sendNotification(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.sendNotification(c, u || null, b); }

  // orders + payments
  @Get('orders') orders(@Council() c: string, @Query() q: any) { return this.svc.listOrders(c, q); }
  @Get('orders/:id') orderDetail(@Council() c: string, @Param('id') id: string) { return this.svc.order(c, id); }
  @Post('orders') createOrder(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createOrder(c, u || null, b); }
  @Post('orders/:id/pay') pay(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.takePayment(c, u || null, id, b); }
  @Post('orders/:id/refund') refund(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.refundOrder(c, u || null, id); }
  @Post('orders/:id/cancel') cancelOrder(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.cancelOrder(c, u || null, id); }
}
