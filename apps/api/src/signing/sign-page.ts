/* =============================================================================
 * THE ONE-PERSON SIGNING PAGE (FRM-05, build 45)
 *
 * What the link in a signing email opens, for a party who is neither a
 * resident with the app nor an officer. Served by the API with its script from
 * the same origin. A signature is drawn on a pad (mouse, pen or touch) or
 * typed; the strokes are sent, and the council's server draws the picture.
 * Accessible: every control has a label, the pad has a typed alternative that
 * needs no pointer at all (WCAG 2.5.1 and 2.1.1), and errors are announced.
 * ===========================================================================*/
const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);

export function signPage(council: string, token: string, title: string) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="robots" content="noindex" />
<title>${esc(title)}</title>
<style>
  * { box-sizing: border-box; } body { margin: 0; font: 16px/1.5 Arial, Helvetica, sans-serif; color: #1f2933; background: #f5f7fa; }
  main { max-width: 720px; margin: 16px auto; background: #fff; padding: 20px; border-radius: 6px; }
  h1 { font-size: 1.4rem; } button { font: inherit; min-height: 44px; padding: 8px 16px; border-radius: 6px; border: 2px solid #1f4d78; background: #fff; cursor: pointer; }
  button.primary { background: #1f4d78; color: #fff; font-weight: bold; } :focus-visible { outline: 3px solid #1f4d78; outline-offset: 2px; }
  canvas { border: 2px solid #9aa5b1; border-radius: 6px; width: 100%; height: 180px; touch-action: none; background: #fff; }
  input[type=text], textarea { font: inherit; padding: 10px; border: 2px solid #9aa5b1; border-radius: 6px; width: 100%; min-height: 44px; }
  .err { color: #b42318; font-weight: bold; } .muted { color: #52606d; } fieldset { border: 0; padding: 0; margin: 12px 0; } legend { font-weight: bold; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; margin: 12px 0; } label.choice { display: flex; gap: 8px; align-items: center; min-height: 44px; }
</style>
</head>
<body><main id="app" data-council="${esc(council)}" data-token="${esc(token)}"><p>Loading the document.</p></main>
<div id="live" style="position:absolute;left:-9999px" aria-live="polite"></div>
<script src="/api/public/sign/sign.js"></script></body></html>`;
}

export const SIGN_JS = String.raw`(function () {
  var app = document.getElementById('app'), live = document.getElementById('live');
  var base = '/api/public/sign/' + encodeURIComponent(app.getAttribute('data-council')) + '/' + app.getAttribute('data-token');
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function api(m, p, b) { return fetch(base + p, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.message || 'Something went wrong.'); return j; }); }); }
  var strokes = [], cur = null, d = null;
  function show(msg, ok) { var e = document.getElementById('msg'); e.className = ok ? '' : 'err'; e.textContent = msg; live.textContent = msg; }
  function render() {
    var url = 'data:application/pdf;base64,' + d.document.contentBase64;
    if (d.myStatus === 'signed') { app.innerHTML = '<h1>' + esc(d.title) + '</h1><p>You have signed this document. Thank you.</p>'; return; }
    if (d.status !== 'out' || d.myStatus !== 'current') { app.innerHTML = '<h1>' + esc(d.title) + '</h1><p>' + (d.status !== 'out' ? 'This document is ' + esc(d.status) + ' and can no longer be signed.' : 'It is not your turn to sign yet. You will get another email when it is.') + '</p>'; return; }
    app.innerHTML = '<h1>' + esc(d.title) + '</h1><p class="muted">' + esc(d.reference) + '. You sign as ' + esc(d.role) + ', ' + esc(d.name) + '.</p>'
      + '<p><a href="' + url + '" download="' + esc(d.document.filename) + '">Download the document to read it (PDF)</a></p>'
      + '<fieldset><legend>How do you want to sign?</legend><label class="choice"><input type="radio" name="m" value="drawn" checked /> Draw my signature</label><label class="choice"><input type="radio" name="m" value="typed" /> Type my name</label></fieldset>'
      + '<div id="drawn"><label for="pad">Draw your signature in the box with a mouse, pen or finger</label><canvas id="pad" width="600" height="180"></canvas><div class="row"><button type="button" id="clear">Clear</button></div></div>'
      + '<div id="typed" hidden><label for="tn">Type your full name</label><input type="text" id="tn" autocomplete="name" /></div>'
      + '<label class="choice"><input type="checkbox" id="agree" /> This is my signature, and I agree to the document.</label>'
      + '<p id="msg" role="alert"></p><div class="row"><button type="button" class="primary" id="sign">Sign</button><button type="button" id="decline">I will not sign</button></div>';
    var pad = document.getElementById('pad'), ctx = pad.getContext('2d'); ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.strokeStyle = '#111';
    function pt(e) { var r = pad.getBoundingClientRect(); return [Math.round((e.clientX - r.left) * pad.width / r.width), Math.round((e.clientY - r.top) * pad.height / r.height)]; }
    pad.addEventListener('pointerdown', function (e) { pad.setPointerCapture(e.pointerId); cur = [pt(e)]; strokes.push(cur); });
    pad.addEventListener('pointermove', function (e) { if (!cur) return; var p = pt(e), q = cur[cur.length - 1]; cur.push(p); ctx.beginPath(); ctx.moveTo(q[0], q[1]); ctx.lineTo(p[0], p[1]); ctx.stroke(); });
    pad.addEventListener('pointerup', function () { cur = null; });
    document.getElementById('clear').onclick = function () { strokes = []; ctx.clearRect(0, 0, pad.width, pad.height); };
    Array.prototype.forEach.call(document.querySelectorAll('input[name=m]'), function (r) { r.onchange = function () { var t = document.querySelector('input[name=m]:checked').value === 'typed'; document.getElementById('typed').hidden = !t; document.getElementById('drawn').hidden = t; }; });
    document.getElementById('sign').onclick = function () {
      var m = document.querySelector('input[name=m]:checked').value;
      api('POST', '/sign', { method: m, strokes: strokes, width: pad.width, height: pad.height, typedName: document.getElementById('tn').value, agree: document.getElementById('agree').checked })
        .then(function (r) { app.innerHTML = '<h1>' + esc(d.title) + '</h1><p>' + (r.completed ? 'Signed. Everyone has now signed, and the council has the signed copy.' : 'Signed. Thank you. The next person has been asked to sign.') + '</p>'; })
        .catch(function (e) { show(e.message); });
    };
    document.getElementById('decline').onclick = function () {
      app.insertAdjacentHTML('beforeend', '<label for="why">Why are you not signing?</label><textarea id="why"></textarea><div class="row"><button type="button" id="dsend">Tell the council</button></div>');
      document.getElementById('why').focus();
      document.getElementById('dsend').onclick = function () { api('POST', '/decline', { reason: document.getElementById('why').value }).then(function () { app.innerHTML = '<h1>' + esc(d.title) + '</h1><p>The council has been told you will not sign.</p>'; }).catch(function (e) { show(e.message); }); };
    };
  }
  api('GET', '/data').then(function (x) { d = x; render(); }).catch(function (e) { app.innerHTML = '<h1>Signing</h1><p class="err" role="alert">' + esc(e.message) + '</p>'; });
})();`;
