import { createParamDecorator, ExecutionContext } from '@nestjs/common';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolves the acting user (for audit + created_by/updated_by). Prefers the
 * authenticated user attached by AuthGuard (req.user.id), so every write is
 * attributed to whoever is signed in. Falls back to the `X-User-Id` header for
 * contexts without a session. The user columns are UUIDs, so a non-UUID value
 * is treated as "no user" (null) rather than being passed to Postgres, where it
 * would raise `invalid input syntax for type uuid` and 500 every write.
 */
export const ActingUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): string | null => {
  const req = ctx.switchToHttp().getRequest();
  const fromSession = req.user?.id;
  if (typeof fromSession === 'string' && UUID_RE.test(fromSession)) return fromSession;
  const raw = req.headers['x-user-id'];
  const val = Array.isArray(raw) ? raw[0] : raw;
  return typeof val === 'string' && UUID_RE.test(val.trim()) ? val.trim() : null;
});
