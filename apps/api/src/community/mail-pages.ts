/* =============================================================================
 * THE PAGES A RECIPIENT'S LINKS OPEN (MKT-04, build 45)
 *
 * Unsubscribe: a page with one button, because a link that unsubscribes when
 * it is merely fetched would be triggered by mail scanners. The one-click POST
 * a mail client makes from the List-Unsubscribe header needs no page at all.
 * The preference centre: the council's public lists, email and text consent,
 * and "unsubscribe from everything". Served by the API with the script from
 * the same origin; labelled controls; nothing tracked.
 * ===========================================================================*/
const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);
const STYLE = `* { box-sizing: border-box; } body { margin: 0; font: 16px/1.5 Arial, Helvetica, sans-serif; color: #1f2933; background: #f5f7fa; }
  main { max-width: 640px; margin: 24px auto; background: #fff; padding: 24px; border-radius: 6px; } h1 { font-size: 1.4rem; }
  button { font: inherit; min-height: 44px; padding: 8px 18px; border-radius: 6px; border: 2px solid #1f4d78; background: #1f4d78; color: #fff; font-weight: bold; cursor: pointer; }
  label { display: flex; gap: 10px; align-items: center; min-height: 44px; } input[type=checkbox] { width: 22px; height: 22px; } :focus-visible { outline: 3px solid #1f4d78; outline-offset: 2px; }
  fieldset { border: 1px solid #c7ccd2; border-radius: 6px; margin: 12px 0; padding: 8px 14px; } legend { font-weight: bold; } .muted { color: #52606d; }`;

export function unsubscribePage(council: string, token: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="robots" content="noindex" />
<title>Unsubscribe</title><style>${STYLE}</style></head><body><main>
<h1>Unsubscribe</h1><p>Stop receiving these emails from the council.</p>
<form method="post" action="/api/public/mail/${esc(encodeURIComponent(council))}/u/${esc(token)}"><input type="hidden" name="List-Unsubscribe" value="One-Click" /><button type="submit">Unsubscribe</button></form>
<p class="muted">Or choose which emails you get: <a href="/api/public/mail/${esc(encodeURIComponent(council))}/p/${esc(token)}">your email preferences</a>.</p>
</main></body></html>`;
}

export function prefsPage(council: string, token: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="robots" content="noindex" />
<title>Your email preferences</title><style>${STYLE}</style></head><body><main id="app" data-council="${esc(council)}" data-token="${esc(token)}"><p>Loading your preferences.</p></main>
<script src="/api/public/mail/prefs.js"></script></body></html>`;
}

export const PREFS_JS = String.raw`(function () {
  var app = document.getElementById('app');
  var base = '/api/public/mail/' + encodeURIComponent(app.getAttribute('data-council')) + '/p/' + app.getAttribute('data-token');
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function api(m, p, b) { return fetch(base + p, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.message || 'Something went wrong.'); return j; }); }); }
  function render(d, msg) {
    app.innerHTML = '<h1>Your email preferences</h1>' + (d.firstName ? '<p>Hello ' + esc(d.firstName) + '.</p>' : '')
      + '<p id="msg" role="status">' + esc(msg || '') + '</p>'
      + '<fieldset><legend>How the council may contact you</legend><label><input type="checkbox" id="em"' + (d.email ? ' checked' : '') + ' /> By email</label><label><input type="checkbox" id="sm"' + (d.sms ? ' checked' : '') + ' /> By text message</label></fieldset>'
      + (d.lists.length ? '<fieldset><legend>Lists you are on</legend>' + d.lists.map(function (l) { return '<label><input type="checkbox" name="l" value="' + esc(l.id) + '"' + (l.member ? ' checked' : '') + ' /> ' + esc(l.name) + (l.description ? ' <span class="muted">' + esc(l.description) + '</span>' : '') + '</label>'; }).join('') + '</fieldset>' : '')
      + '<p><button type="button" id="save">Save my preferences</button></p>'
      + '<fieldset><legend>Everything</legend><label><input type="checkbox" id="all"' + (d.unsubscribed ? ' checked' : '') + ' /> Unsubscribe me from every council email and text</label></fieldset>';
    document.getElementById('save').onclick = function () {
      var lists = Array.prototype.map.call(document.querySelectorAll('input[name=l]:checked'), function (x) { return x.value; });
      api('POST', '', { email: document.getElementById('em').checked, sms: document.getElementById('sm').checked, lists: lists, unsubscribeAll: document.getElementById('all').checked })
        .then(function (n) { render(n, 'Saved.'); document.getElementById('msg').focus(); }).catch(function (e) { render(d, e.message); });
    };
  }
  api('GET', '/data').then(function (d) { render(d); }).catch(function (e) { app.innerHTML = '<h1>Your email preferences</h1><p role="alert">' + esc(e.message) + '</p>'; });
})();`;
