/* =============================================================================
 * THE PUBLIC SURVEY PAGE (SRV-01 and SRV-02, build 44)
 *
 * What a public link, a QR code and an invitation open: a plain page served by
 * the API, with its script from the same origin (the API's content security
 * policy allows nothing else). No framework, no outside fonts, no tracking.
 *
 * WCAG 2.2 AA, question type by question type:
 *   every group of choices is a fieldset with its legend; every field has a
 *   label; a required question says "required" in words; a rating or NPS is a
 *   row of real radio buttons at least 44 pixels square; a matrix is a table
 *   with row and column headers; a ranking is a list with Move up and Move down
 *   buttons and a spoken announcement; a location is a button that asks the
 *   device plus a typed address, so no map is needed; errors are listed at the
 *   top with links to each question and are announced, and each field carries
 *   its own message; on each new page focus goes to the page heading; the
 *   brand colour is only used for buttons when white text on it is readable,
 *   otherwise the text is dark; nothing moves.
 * ===========================================================================*/
const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);

export function surveyPage(council: string, mode: 'public' | 'invite', token: string, title: string, lang: string, channel?: string) {
  return `<!doctype html>
<html lang="${esc(lang || 'en')}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>${esc(title)}</title>
<style>
  :root { --c: #2A878E; --on: #ffffff; --ink: #1f2933; --muted: #52606d; --line: #9aa5b1; --bad: #b42318; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.5 Arial, Helvetica, sans-serif; color: var(--ink); background: #f5f7fa; }
  .wrap { max-width: 760px; margin: 0 auto; padding: 16px; }
  header.brand { background: var(--c); color: var(--on); padding: 14px 16px; display: flex; align-items: center; gap: 12px; }
  header.brand img { max-height: 48px; max-width: 200px; background: #fff; padding: 4px; border-radius: 4px; }
  main { background: #fff; padding: 20px; border-radius: 6px; margin-top: 16px; }
  h1 { font-size: 1.5rem; margin: 0 0 8px; } h2 { font-size: 1.25rem; margin: 16px 0 8px; } h3 { font-size: 1.05rem; margin: 18px 0 6px; color: var(--muted); }
  fieldset { border: 0; padding: 0; margin: 0 0 22px; } legend, .qlabel { font-weight: bold; padding: 0; margin-bottom: 6px; display: block; }
  .help { color: var(--muted); font-size: .95rem; margin: 0 0 8px; }
  .req { font-weight: normal; color: var(--muted); }
  .scale { display: flex; flex-wrap: wrap; gap: 6px; } .scale label { position: relative; }
  .scale input { position: absolute; opacity: 0; width: 44px; height: 44px; margin: 0; cursor: pointer; }
  .scale span { display: inline-flex; align-items: center; justify-content: center; min-width: 44px; min-height: 44px; padding: 0 8px; border: 2px solid var(--line); border-radius: 6px; background: #fff; }
  .scale input:checked + span { background: var(--c); color: var(--on); border-color: var(--c); font-weight: bold; }
  .scale input:focus-visible + span { outline: 3px solid #1f4d78; outline-offset: 2px; }
  .ends { display: flex; justify-content: space-between; color: var(--muted); font-size: .9rem; margin-top: 4px; }
  .choice { display: flex; align-items: center; gap: 10px; min-height: 44px; } .choice input { width: 22px; height: 22px; }
  input[type=text], input[type=date], textarea, select { font: inherit; padding: 10px; border: 2px solid var(--line); border-radius: 6px; width: 100%; max-width: 100%; min-height: 44px; }
  textarea { min-height: 120px; }
  :focus-visible { outline: 3px solid #1f4d78; outline-offset: 2px; }
  table.matrix { border-collapse: collapse; width: 100%; } table.matrix th, table.matrix td { border-bottom: 1px solid #e4e7eb; padding: 8px; text-align: center; }
  table.matrix th[scope=row] { text-align: left; font-weight: normal; } table.matrix input { width: 22px; height: 22px; }
  ol.rank { padding-left: 1.5rem; } ol.rank li { display: flex; align-items: center; gap: 8px; min-height: 44px; border-bottom: 1px solid #e4e7eb; }
  ol.rank li span { flex: 1; }
  button { font: inherit; min-height: 44px; min-width: 44px; padding: 8px 16px; border-radius: 6px; border: 2px solid var(--c); background: #fff; color: var(--ink); cursor: pointer; }
  button.primary { background: var(--c); color: var(--on); font-weight: bold; }
  .nav { display: flex; justify-content: space-between; gap: 12px; margin-top: 20px; }
  .err { color: var(--bad); font-weight: bold; margin: 4px 0; }
  .summary { border: 3px solid var(--bad); padding: 12px 16px; border-radius: 6px; margin-bottom: 16px; } .summary a { color: var(--bad); }
  [aria-invalid=true] { border-color: var(--bad) !important; }
  .progress { margin: 0 0 12px; } progress { width: 100%; height: 12px; }
  .muted { color: var(--muted); } .lang { margin: 0 0 12px; max-width: 280px; }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  @media (max-width: 560px) { table.matrix thead { display: none; } table.matrix tr { display: block; padding: 8px 0; } table.matrix td, table.matrix th { display: flex; justify-content: space-between; border: 0; } table.matrix td::before { content: attr(data-col); } }
</style>
</head>
<body>
<div id="app" data-council="${esc(council)}" data-mode="${mode}" data-token="${esc(token)}" data-channel="${esc(channel || '')}"><div class="wrap"><main><p>Loading the survey.</p></main></div></div>
<div id="live" class="sr" aria-live="polite"></div>
<script src="/api/public/surveys/survey.js"></script>
</body>
</html>`;
}

export const SURVEY_JS = String.raw`(function () {
  var app = document.getElementById('app'); var live = document.getElementById('live');
  var council = app.getAttribute('data-council'), mode = app.getAttribute('data-mode'), token = app.getAttribute('data-token'), channel = app.getAttribute('data-channel') || 'link';
  var base = '/api/public/surveys/' + encodeURIComponent(council) + '/';
  var defn = null, answers = {}, resume = null, page = null, errors = {}, history = [];
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function say(t) { live.textContent = ''; setTimeout(function () { live.textContent = t; }, 50); }
  function store(k, v) { try { if (v == null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch (e) {} }
  function recall(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
  function api(method, path, body) {
    return fetch(base + path, { method: method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.message || 'Something went wrong. Please try again.'); return j; }); });
  }
  function lum(hex) { var n = parseInt(hex.slice(1), 16), rgb = [n >> 16 & 255, n >> 8 & 255, n & 255].map(function (v) { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }); return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2]; }
  function brand(s) {
    var c = /^#[0-9a-f]{6}$/i.test(s.colour) ? s.colour : '#2A878E';
    var whiteOk = (1.05) / (lum(c) + .05) >= 4.5;
    document.documentElement.style.setProperty('--c', c); document.documentElement.style.setProperty('--on', whiteOk ? '#ffffff' : '#1f2933');
    document.documentElement.lang = s.language || 'en'; document.title = s.title;
  }
  function blank(v) { return v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length); }
  function cond(c) {
    var v = answers[c.q];
    if (c.op === 'answered') return !blank(v); if (c.op === 'not_answered') return blank(v);
    if (c.op === 'includes' || c.op === 'eq') return Array.isArray(v) ? v.map(String).indexOf(String(c.value)) >= 0 : String(v == null ? '' : v) === String(c.value == null ? '' : c.value);
    if (c.op === 'ne') return Array.isArray(v) ? v.map(String).indexOf(String(c.value)) < 0 : String(v == null ? '' : v) !== String(c.value == null ? '' : c.value);
    if (blank(v)) return false; var a = Number(v), b = Number(c.value); if (isNaN(a) || isNaN(b)) return false;
    return c.op === 'lt' ? a < b : c.op === 'gt' ? a > b : c.op === 'lte' ? a <= b : a >= b;
  }
  function group(g) { if (!g) return true; var all = g.all || [], any = g.any || []; if (!all.length && !any.length) return true; return all.every(cond) && (!any.length || any.some(cond)); }
  function byCode() { var m = {}; defn.pages.forEach(function (p) { p.questions.forEach(function (q) { m[q.code] = q; }); }); return m; }
  function text(q, v) { if (blank(v)) return ''; if (Array.isArray(v)) return v.join(', '); if (q && q.qtype === 'location') return v.address || (v.lat != null ? Number(v.lat).toFixed(5) + ', ' + Number(v.lng).toFixed(5) : ''); if (q && q.qtype === 'file') return v.name || 'a file'; if (typeof v === 'object') return Object.keys(v).map(function (k) { return k + ': ' + v[k]; }).join('; '); return String(v); }
  function pipe(s) { var m = byCode(); return String(s == null ? '' : s).replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, function (_, c) { return text(m[c], answers[c]); }); }
  function nextOf(id) {
    var ps = defn.pages; var i = -1; for (var k = 0; k < ps.length; k++) if (ps[k].id === id) i = k;
    var rules = (ps[i] && ps[i].skipRules) || [];
    for (var r = 0; r < rules.length; r++) if (group(rules[r].when)) { if (rules[r].goto === 'end') return null; return rules[r].goto; }
    return ps[i + 1] ? ps[i + 1].id : null;
  }
  function path() { var out = [], at = defn.pages[0] && defn.pages[0].id; while (at && out.indexOf(at) < 0) { out.push(at); at = nextOf(at); } return out; }

  function shell(inner) {
    var s = defn.survey;
    return '<header class="brand">' + (s.logo ? '<img src="' + esc(s.logo) + '" alt="' + esc(s.brand || '') + '" />' : '') + '<span>' + esc(s.brand || '') + '</span></header>'
      + '<div class="wrap"><main id="main">' + inner + '</main></div>';
  }
  function langPicker() {
    var s = defn.survey; if (!s.languages || s.languages.length < 2) return '';
    var names = { en: 'English', zh: '中文', ar: 'العربية', vi: 'Tiếng Việt', el: 'Ελληνικά', it: 'Italiano', ko: '한국어', hi: 'हिन्दी', es: 'Español', fil: 'Filipino', ne: 'नेपाली', pa: 'ਪੰਜਾਬੀ' };
    return '<div class="lang"><label for="lang">Language</label><select id="lang">' + s.languages.map(function (l) { return '<option value="' + esc(l) + '"' + (l === s.language ? ' selected' : '') + '>' + esc(names[l] || l) + '</option>'; }).join('') + '</select></div>';
  }
  function req(q) { return q.required ? ' <span class="req">(required)</span>' : ' <span class="req">(optional)</span>'; }
  function errFor(q) { return errors[q.code] ? '<p class="err" id="e_' + q.code + '">' + esc(errors[q.code]) + '</p>' : ''; }
  function described(q) { var ids = []; if (q.help) ids.push('h_' + q.code); if (errors[q.code]) ids.push('e_' + q.code); return ids.length ? ' aria-describedby="' + ids.join(' ') + '"' : ''; }
  function inv(q) { return errors[q.code] ? ' aria-invalid="true"' : ''; }
  function help(q) { return q.help ? '<p class="help" id="h_' + q.code + '">' + esc(pipe(q.help)) + '</p>' : ''; }
  function question(q) {
    var v = answers[q.code], c = q.code, p = esc(pipe(q.prompt)), out = '';
    if (q.qtype === 'rating' || q.qtype === 'nps') {
      var lo = q.qtype === 'nps' ? 0 : 1, hi = q.qtype === 'nps' ? 10 : (q.scaleMax || 5), opts = '';
      for (var n = lo; n <= hi; n++) opts += '<label><input type="radio" name="' + c + '" value="' + n + '"' + (Number(v) === n && v !== '' && v != null ? ' checked' : '') + inv(q) + ' /><span>' + n + '<span class="sr">' + (n === lo && q.lowLabel ? ', ' + esc(q.lowLabel) : n === hi && q.highLabel ? ', ' + esc(q.highLabel) : '') + '</span></span></label>';
      out = '<fieldset id="q_' + c + '"' + described(q) + '><legend>' + p + req(q) + '</legend>' + help(q) + errFor(q) + '<div class="scale">' + opts + '</div>'
        + (q.lowLabel || q.highLabel ? '<div class="ends" aria-hidden="true"><span>' + esc(q.lowLabel || '') + '</span><span>' + esc(q.highLabel || '') + '</span></div>' : '') + '</fieldset>';
    } else if (q.qtype === 'single' || q.qtype === 'multi') {
      var t = q.qtype === 'single' ? 'radio' : 'checkbox', arr = Array.isArray(v) ? v : [v];
      out = '<fieldset id="q_' + c + '"' + described(q) + '><legend>' + p + req(q) + '</legend>' + help(q) + errFor(q)
        + q.options.map(function (o, i) { return '<div class="choice"><input type="' + t + '" id="' + c + '_' + i + '" name="' + c + '" value="' + esc(o.value) + '"' + (arr.indexOf(o.value) >= 0 ? ' checked' : '') + inv(q) + ' /><label for="' + c + '_' + i + '">' + esc(o.label) + '</label></div>'; }).join('') + '</fieldset>';
    } else if (q.qtype === 'matrix') {
      var mv = v || {};
      out = '<fieldset id="q_' + c + '"' + described(q) + '><legend>' + p + req(q) + '</legend>' + help(q) + errFor(q) + '<table class="matrix"><thead><tr><td></td>'
        + q.options.map(function (o) { return '<th scope="col">' + esc(o.label) + '</th>'; }).join('') + '</tr></thead><tbody>'
        + q.matrixRows.map(function (r, ri) { return '<tr><th scope="row" id="' + c + '_r' + ri + '">' + esc(r.label) + '</th>' + q.options.map(function (o, oi) { return '<td data-col="' + esc(o.label) + '"><input type="radio" name="' + c + '__' + ri + '" value="' + esc(o.value) + '" aria-labelledby="' + c + '_r' + ri + ' ' + c + '_c' + oi + '"' + (mv[r.value] === o.value ? ' checked' : '') + ' /><span class="sr" id="' + c + '_c' + oi + '">' + esc(o.label) + '</span></td>'; }).join('') + '</tr>'; }).join('')
        + '</tbody></table></fieldset>';
    } else if (q.qtype === 'ranking') {
      var order = Array.isArray(v) && v.length ? v : q.options.map(function (o) { return o.value; });
      var label = {}; q.options.forEach(function (o) { label[o.value] = o.label; });
      out = '<fieldset id="q_' + c + '"' + described(q) + '><legend>' + p + req(q) + '</legend>' + help(q) + errFor(q) + '<p class="help">Put them in order, most important first. Use the buttons to move an item.</p><ol class="rank" data-code="' + c + '">'
        + order.map(function (val, i) { return '<li data-v="' + esc(val) + '"><span>' + esc(label[val] || val) + '</span><button type="button" data-move="-1" data-i="' + i + '" aria-label="Move ' + esc(label[val] || val) + ' up"' + (i === 0 ? ' disabled' : '') + '>Up</button><button type="button" data-move="1" data-i="' + i + '" aria-label="Move ' + esc(label[val] || val) + ' down"' + (i === order.length - 1 ? ' disabled' : '') + '>Down</button></li>'; }).join('') + '</ol></fieldset>';
      if (!Array.isArray(v) || !v.length) answers[c] = order.slice();
    } else if (q.qtype === 'text') {
      out = '<div id="q_' + c + '"><label class="qlabel" for="f_' + c + '">' + p + req(q) + '</label>' + help(q) + errFor(q) + '<textarea id="f_' + c + '" name="' + c + '" maxlength="5000"' + described(q) + inv(q) + '>' + esc(v || '') + '</textarea></div>';
    } else if (q.qtype === 'date') {
      out = '<div id="q_' + c + '"><label class="qlabel" for="f_' + c + '">' + p + req(q) + '</label>' + help(q) + errFor(q) + '<input type="date" id="f_' + c + '" name="' + c + '" value="' + esc(v || '') + '"' + described(q) + inv(q) + ' /></div>';
    } else if (q.qtype === 'file') {
      out = '<div id="q_' + c + '"><label class="qlabel" for="f_' + c + '">' + p + req(q) + '</label>' + help(q) + '<p class="help">A photo (PNG or JPEG) or a PDF, up to 5 MB.</p>' + errFor(q)
        + (v && v.name ? '<p>Attached: ' + esc(v.name) + '</p>' : '') + '<input type="file" id="f_' + c + '" name="' + c + '" accept="image/png,image/jpeg,application/pdf"' + described(q) + inv(q) + ' /></div>';
    } else if (q.qtype === 'location') {
      var lv = v || {};
      out = '<fieldset id="q_' + c + '"' + described(q) + '><legend>' + p + req(q) + '</legend>' + help(q) + errFor(q)
        + '<p><button type="button" data-locate="' + c + '">Use my current location</button> <span id="loc_' + c + '" class="muted">' + (lv.lat != null ? 'Location recorded: ' + Number(lv.lat).toFixed(5) + ', ' + Number(lv.lng).toFixed(5) : '') + '</span></p>'
        + '<label for="f_' + c + '">Or type the address or a description of the place</label><input type="text" id="f_' + c + '" name="' + c + '" value="' + esc(lv.address || '') + '" autocomplete="street-address" /></fieldset>';
    }
    return out;
  }
  function render() {
    var s = defn.survey, pth = path(), ps = s.layout === 'single' ? pth : [page];
    var idx = pth.indexOf(page);
    var errs = Object.keys(errors);
    var html = langPicker() + '<h1>' + esc(s.title) + '</h1>';
    if (s.showProgress && s.layout !== 'single' && pth.length > 1) html += '<div class="progress"><label for="prog">Page ' + (idx + 1) + ' of ' + pth.length + '</label><progress id="prog" max="' + pth.length + '" value="' + (idx + 1) + '">Page ' + (idx + 1) + ' of ' + pth.length + '</progress></div>';
    if (errs.length) html += '<div class="summary" role="alert" tabindex="-1" id="summary"><h2>Please check ' + (errs.length === 1 ? 'this answer' : 'these ' + errs.length + ' answers') + '</h2><ul>' + errs.map(function (k) { return '<li><a href="#q_' + k + '">' + esc(errors[k]) + '</a></li>'; }).join('') + '</ul></div>';
    html += '<form id="f" novalidate>';
    ps.forEach(function (pid) {
      var pg = defn.pages.filter(function (x) { return x.id === pid; })[0]; if (!pg) return;
      html += '<h2 id="ph_' + pg.id + '" tabindex="-1">' + esc(pipe(pg.title || (s.layout === 'single' ? '' : 'Page ' + (idx + 1)))) + '</h2>' + (pg.description ? '<p class="help">' + esc(pipe(pg.description)) + '</p>' : '');
      var section = null;
      pg.questions.forEach(function (q) { if (!group(q.showIf)) return; if (q.section && q.section !== section) { section = q.section; html += '<h3>' + esc(q.section) + '</h3>'; } html += question(q); });
    });
    var last = s.layout === 'single' || nextOf(page) === null;
    html += '<div class="nav">' + (s.layout !== 'single' && idx > 0 ? '<button type="button" id="back">Back</button>' : '<span></span>') + '<button type="submit" class="primary">' + (last ? 'Send my answers' : 'Next') + '</button></div></form>';
    app.innerHTML = shell(html);
    wire();
  }
  function read(q) {
    var f = document.getElementById('f'), c = q.code;
    if (q.qtype === 'rating' || q.qtype === 'nps') { var r = f.querySelector('input[name="' + c + '"]:checked'); return r ? Number(r.value) : undefined; }
    if (q.qtype === 'single') { var s1 = f.querySelector('input[name="' + c + '"]:checked'); return s1 ? s1.value : undefined; }
    if (q.qtype === 'multi') { return Array.prototype.map.call(f.querySelectorAll('input[name="' + c + '"]:checked'), function (x) { return x.value; }); }
    if (q.qtype === 'matrix') { var o = {}; q.matrixRows.forEach(function (row, ri) { var m = f.querySelector('input[name="' + c + '__' + ri + '"]:checked'); if (m) o[row.value] = m.value; }); return Object.keys(o).length ? o : undefined; }
    if (q.qtype === 'ranking') return answers[c];
    if (q.qtype === 'text' || q.qtype === 'date') { var t = document.getElementById('f_' + c).value; return t.trim() ? t : undefined; }
    if (q.qtype === 'location') { var a = document.getElementById('f_' + c).value.trim(), cur = answers[c] || {}; var out = {}; if (cur.lat != null) { out.lat = cur.lat; out.lng = cur.lng; } if (a) out.address = a; return Object.keys(out).length ? out : undefined; }
    if (q.qtype === 'file') return answers[c];
  }
  function collect() { var s = defn.survey, ps = s.layout === 'single' ? path() : [page]; ps.forEach(function (pid) { var pg = defn.pages.filter(function (x) { return x.id === pid; })[0]; pg.questions.forEach(function (q) { if (group(q.showIf)) { var v = read(q); if (v === undefined) delete answers[q.code]; else answers[q.code] = v; } }); }); }
  function wire() {
    var f = document.getElementById('f'); if (!f) return;
    var lang = document.getElementById('lang'); if (lang) lang.onchange = function () { collect(); load(lang.value, true); };
    f.addEventListener('change', function (e) {
      var t = e.target; if (t.type === 'file') {
        var file = t.files && t.files[0], c = t.name; if (!file) return;
        if (file.size > 5 * 1024 * 1024) { errors[c] = 'Attach a file of up to 5 MB.'; collect(); render(); return; }
        var rd = new FileReader(); rd.onload = function () { answers[c] = { name: file.name, type: file.type, dataBase64: String(rd.result).split(',')[1] }; say(file.name + ' attached.'); }; rd.readAsDataURL(file); return;
      }
      if (t.type === 'radio' || t.type === 'checkbox') { var before = JSON.stringify(path()); collect(); if (JSON.stringify(path()) !== before || needsRedraw()) { var id = t.id || null; render(); if (id && document.getElementById(id)) document.getElementById(id).focus(); } }
    });
    Array.prototype.forEach.call(f.querySelectorAll('[data-move]'), function (b) {
      b.onclick = function () {
        var ol = b.closest('ol'), c = ol.getAttribute('data-code'), i = Number(b.getAttribute('data-i')), d = Number(b.getAttribute('data-move')), arr = answers[c].slice();
        var x = arr[i]; arr[i] = arr[i + d]; arr[i + d] = x; answers[c] = arr; collect(); render();
        var nb = document.querySelector('ol[data-code="' + c + '"] button[data-i="' + (i + d) + '"][data-move="' + d + '"]') || document.querySelector('ol[data-code="' + c + '"] button[data-i="' + (i + d) + '"]');
        if (nb) nb.focus(); say(b.getAttribute('aria-label').replace(/^Move /, '').replace(/ (up|down)$/, '') + ' is now number ' + (i + d + 1) + '.');
      };
    });
    Array.prototype.forEach.call(f.querySelectorAll('[data-locate]'), function (b) {
      b.onclick = function () {
        var c = b.getAttribute('data-locate'), out = document.getElementById('loc_' + c);
        if (!navigator.geolocation) { out.textContent = 'This device cannot share its location. Type the address instead.'; return; }
        out.textContent = 'Finding your location.';
        navigator.geolocation.getCurrentPosition(function (p) { var cur = answers[c] || {}; cur.lat = p.coords.latitude; cur.lng = p.coords.longitude; answers[c] = cur; out.textContent = 'Location recorded: ' + cur.lat.toFixed(5) + ', ' + cur.lng.toFixed(5); say(out.textContent); },
          function () { out.textContent = 'The location could not be found. Type the address instead.'; say(out.textContent); }, { timeout: 15000 });
      };
    });
    var back = document.getElementById('back'); if (back) back.onclick = function () { collect(); errors = {}; page = history.pop() || defn.pages[0].id; render(); focusPage(); };
    f.onsubmit = function (e) { e.preventDefault(); collect(); send(); };
  }
  var lastVisible = '';
  function needsRedraw() { var v = []; defn.pages.forEach(function (p) { p.questions.forEach(function (q) { if (group(q.showIf)) v.push(q.code); }); }); var k = v.join(','); var changed = k !== lastVisible; lastVisible = k; return changed; }
  function focusPage() { var h = document.getElementById('ph_' + page) || document.querySelector('h1'); if (h) { h.setAttribute('tabindex', '-1'); h.focus(); } }
  function payload() { var out = {}; var s = defn.survey, ps = s.layout === 'single' ? path() : [page]; ps.forEach(function (pid) { var pg = defn.pages.filter(function (x) { return x.id === pid; })[0]; pg.questions.forEach(function (q) { if (group(q.showIf) && answers[q.code] !== undefined) out[q.code] = answers[q.code]; }); }); return out; }
  function send() {
    var go = function () {
      return api('POST', 'r/' + resume + '/page', { pageId: defn.survey.layout === 'single' ? 'all' : page, answers: payload() }).then(function (r) {
        if (!r.ok) { errors = r.errors || {}; render(); var s = document.getElementById('summary'); if (s) s.focus(); return; }
        errors = {}; Object.keys(answers).forEach(function (k) { var a = answers[k]; if (a && a.dataBase64) answers[k] = { name: a.name, keep: true }; });
        if (r.done) { store('svy:' + token, null); app.innerHTML = shell('<h1 tabindex="-1" id="done">' + esc(defn.survey.title) + '</h1><p>' + esc(r.thanks) + '</p>'); document.getElementById('done').focus(); say(r.thanks); return; }
        history.push(page); page = r.nextPage; render(); focusPage();
      });
    };
    var p = resume ? go() : api('POST', (mode === 'invite' ? 'i/' + token : token) + '/start', { lang: defn.survey.language, channel: channel }).then(function (st) { resume = st.resumeToken; store('svy:' + token, resume); return go(); });
    p.catch(function (e) { app.innerHTML = shell('<h1>' + esc(defn.survey.title) + '</h1><p class="err" role="alert">' + esc(e.message) + '</p>'); });
  }
  function load(lang, keep) {
    var saved = recall('svy:' + token);
    var path0 = saved ? 'r/' + saved + (lang ? '?lang=' + encodeURIComponent(lang) : '') : (mode === 'invite' ? 'i/' + token + '/data' : token) + (lang ? '?lang=' + encodeURIComponent(lang) : '');
    api('GET', path0).then(function (d) {
      defn = d; brand(d.survey);
      if (d.closed || !d.pages.length) { app.innerHTML = shell('<h1>' + esc(d.survey.title) + '</h1><p>' + esc(d.closed || 'This survey has no questions yet.') + '</p>'); return; }
      if (d.resumeToken) { resume = d.resumeToken; if (!keep) answers = d.answers || {}; if (d.status === 'complete') { store('svy:' + token, null); resume = null; } }
      if (!page || !keep) page = d.currentPage || d.pages[0].id;
      needsRedraw();
      var intro = d.survey.intro && !keep && !d.resumeToken ? '<p>' + esc(d.survey.intro) + '</p>' : '';
      render(); if (intro) document.querySelector('h1').insertAdjacentHTML('afterend', intro);
    }).catch(function (e) { if (saved) { store('svy:' + token, null); return load(lang, keep); } app.innerHTML = '<div class="wrap"><main><h1>Survey</h1><p class="err" role="alert">' + esc(e.message) + '</p></main></div>'; });
  }
  load(null, false);
})();`;
