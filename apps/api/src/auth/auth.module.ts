import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthController, UsersController } from './auth.controller';
import { SsoController, SsoAdminController, SamlController, SamlAdminController, IdentityProvidersController, IdentityProvidersAdminController } from './sso.controller';
import { MfaController, MfaAdminController } from './mfa.controller';
import { AttachmentEncryptionController, SecretsAdminController } from './secrets.controller';
import { AttachmentCryptoService } from '../storage/attachment-crypto.service';
import { IdentityModule } from '../identity/identity.module';
import { AccessGrantsService } from './access-grants.service';
import { AccessGrantsController } from './access-grants.controller';

/**
 * IdentityModule (OIDC + TOTP) is imported here rather than registered in
 * app.module.ts. It has no controllers of its own — the HTTP surface for both
 * federated sign-in and second-factor authentication lives in this module,
 * because both end in minting an ordinary LGERP session and session creation
 * belongs in exactly one place (AuthService). Nest registers the controllers of
 * every module in the graph, so nothing else has to change to pick them up.
 */
import { ScimService } from './scim.service';
import { ScimController, SsoGroupsAdminController } from './scim.controller';
@Module({
  imports: [IdentityModule],
  providers: [AuthService, AttachmentCryptoService, AccessGrantsService, ScimService],
  controllers: [AuthController, UsersController, AccessGrantsController, SsoController, SsoAdminController, SamlController, SamlAdminController, IdentityProvidersController, IdentityProvidersAdminController, MfaController, MfaAdminController, SecretsAdminController, AttachmentEncryptionController, ScimController, SsoGroupsAdminController],
  exports: [AuthService],
})
export class AuthModule {}
