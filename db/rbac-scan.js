#!/usr/bin/env node
/* =============================================================================
 * rbac-scan.js: EVERY ROUTE THAT CHANGES SOMETHING IS GATED (build 56,
 * remediation plan SEC-07).
 *
 * Reads every controller and lists the POST, PUT, PATCH and DELETE routes that
 * show NO permission decision at all: no @RequirePermission, no @PermModule on
 * the route or its controller (which gates writes as <module>.edit), not
 * @Public, not the officer's own records under /api/me or /api/auth, and no
 * permission check in the handler itself (@Perms(), @CurrentUser() with
 * hasPermission, or a permissions list handed to the service).
 *
 * What is left must be on the reviewed list in db/mlr56test.js, each with the
 * reason it is safe. A new route that arrives with no gate fails that suite.
 *
 *   node db/rbac-scan.js            lists them
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');

function scanRoutes(root) {
  const out = [];
  const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (f.endsWith('.controller.ts')) scan(p); } };
  function scan(p) {
    const s = fs.readFileSync(p, 'utf8');
    for (const c of s.split(/(?=@Controller\()/).slice(1)) {
      const head = c.slice(0, c.indexOf('class '));
      const before = s.slice(Math.max(0, s.indexOf(c) - 400), s.indexOf(c)).split('\n').slice(-4).join('\n');
      const cls = (re) => re.test(head) || re.test(before);
      const clsGate = cls(/@PermModule\(/) || cls(/@RequirePermission\(/);
      const clsPublic = cls(/@Public\(\)/);
      const prefix = (c.match(/@Controller\('([^']*)'/) || [])[1] || '';
      const re = /((?:@[A-Za-z]+\([^@]*?\)\s*)+)\s*(?:async\s+)?([a-zA-Z0-9_]+)\(/g;
      let m;
      while ((m = re.exec(c))) {
        const decos = m[1];
        const v = decos.match(/@(Post|Put|Patch|Delete)\(\s*'?([^')]*)'?/);
        if (!v) continue;
        if (/@Public\(\)/.test(decos) || clsPublic) continue;
        if (/@RequirePermission\(|@PermModule\(/.test(decos) || clsGate) continue;
        const route = (`/${prefix}/${v[2]}`).replace(/\/+$/, '').replace(/\/\//g, '/');
        if (/^\/api\/(me|auth)(\/|$)/.test(route)) continue;
        const sig = c.slice(m.index + m[0].length, c.indexOf('{', m.index + m[0].length) + 400);
        if (/@Perms\(\)|hasPermission\(|@CurrentUser\(\)|permissions/.test(sig)) continue;
        out.push(`${v[1].toUpperCase()} ${route}`);
      }
    }
  }
  walk(root);
  return out.sort();
}
module.exports = { scanRoutes };
if (require.main === module) {
  const list = scanRoutes(path.join(__dirname, '..', 'apps', 'api', 'src'));
  console.log(list.length ? list.join('\n') : 'Every mutating route is gated.');
}
