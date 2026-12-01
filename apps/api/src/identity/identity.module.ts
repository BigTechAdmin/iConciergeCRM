import { SamlService } from './saml.service';
import { Module } from '@nestjs/common';
import { OidcService } from './oidc.service';
import { MfaService } from './mfa.service';
import { AuthPolicyService } from './auth-policy.service';
import { GroupRolesService } from './group-roles.service';
import { IdentityProvidersService } from './identity-providers.service';

/**
 * Federated sign-in (OIDC) and second-factor authentication (TOTP).
 *
 * Providers only — no controllers. The HTTP surface lives in AuthModule
 * (sso.controller.ts, mfa.controller.ts) because completing either flow ends in
 * minting an ordinary LGERP session, and session creation must stay in exactly
 * one place: AuthService. Wiring it the other way round — controllers here,
 * injecting AuthService — would make AuthModule and this module mutually
 * dependent and need forwardRef(), which is a smell that usually means the
 * dependency is pointing the wrong way. It is.
 *
 * TenantService comes from the @Global DatabaseModule, so this module needs no
 * imports at all.
 */
@Module({
  providers: [OidcService, MfaService, AuthPolicyService, GroupRolesService, SamlService, IdentityProvidersService],
  exports: [OidcService, MfaService, AuthPolicyService, GroupRolesService, SamlService, IdentityProvidersService],
})
export class IdentityModule {}
