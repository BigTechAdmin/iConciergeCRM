/**
 * The two fields a module's pay route passes through for hosted card entry
 * (BR-14): `hosted: true` to open the bank's page, `hostedReference` to finish.
 * See `hosted` on CardAuthRequest in gateway.service.ts.
 */
export function hostedFrom(dto: any): { hosted: boolean; hostedReference: string | undefined } {
  return {
    hosted: dto?.hosted === true,
    hostedReference: dto?.hostedReference ? String(dto.hostedReference).slice(0, 40) : undefined,
  };
}
