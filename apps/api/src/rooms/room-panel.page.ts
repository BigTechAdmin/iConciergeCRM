/* The full-screen room panel page (build 43). Plain HTML and one script from the
   same address, so the API's script policy (scripts from this site only) holds.
   It reads the room's feed every twenty seconds and offers Check in when a
   booking is due. Nothing about who booked the room is shown. */
const esc = (s: string) => String(s || '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string));

export function panelPage(council: string, token: string, room: string): string {
  return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(room)}</title>
<style>html,body{margin:0;height:100%;font-family:Arial,sans-serif}body{display:flex;flex-direction:column;background:#0f6e56;color:#fff}body.busy{background:#a32d2d}
header{padding:24px 32px;font-size:28px;font-weight:bold}main{flex:1;padding:0 32px}#status{font-size:56px;font-weight:bold;margin:12px 0 24px}
#current{font-size:24px;margin-bottom:24px}ul{list-style:none;padding:0;font-size:22px}li{padding:8px 0;border-top:1px solid rgba(255,255,255,.3)}
button{font-size:28px;padding:18px 36px;border:0;border-radius:10px;background:#fff;color:#111;cursor:pointer}footer{padding:16px 32px;font-size:16px;opacity:.85}</style></head>
<body data-council="${esc(council)}" data-token="${esc(token)}"><header>${esc(room)}</header><main><div id="status" role="status" aria-live="polite">Loading</div><div id="current"></div>
<div id="checkin"></div><h2>Next</h2><ul id="next"></ul></main><footer>Shown by iConciergeCRM. Updated <span id="updated"></span></footer>
<script src="/api/public/room-panel/panel.js"></script></body></html>`;
}

export const PANEL_JS = `(function(){
var b=document.body,c=b.getAttribute('data-council'),t=b.getAttribute('data-token'),base='/api/public/room-panel/'+encodeURIComponent(c)+'/'+encodeURIComponent(t);
function tm(s){return new Date(s).toLocaleTimeString('en-AU',{hour:'numeric',minute:'2-digit'});}
function el(id){return document.getElementById(id);}
function draw(p){
 el('status').textContent=p.status;b.className=p.available?'':'busy';
 el('current').textContent=p.current?(p.current.subject+', '+tm(p.current.startAt)+' to '+tm(p.current.endAt)+(p.current.checkedIn?', checked in':'')):'';
 var n=el('next');n.innerHTML='';(p.next||[]).forEach(function(x){var li=document.createElement('li');li.textContent=tm(x.startAt)+' to '+tm(x.endAt)+'  '+x.subject;n.appendChild(li);});
 if(!(p.next||[]).length){var li=document.createElement('li');li.textContent='Nothing else today';n.appendChild(li);}
 var ci=el('checkin');ci.innerHTML='';
 if(p.checkIn){var btn=document.createElement('button');btn.textContent='Check in to '+p.checkIn.subject;btn.onclick=function(){btn.disabled=true;
  fetch(base+'/check-in',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({bookingId:p.checkIn.id})}).then(function(r){return r.json();}).then(draw).catch(function(){btn.disabled=false;});};
  ci.appendChild(btn);var note=document.createElement('p');note.textContent='Released for others at '+tm(p.checkIn.releaseAt)+' if nobody checks in.';ci.appendChild(note);}
 el('updated').textContent=tm(p.now);}
function load(){fetch(base).then(function(r){return r.json();}).then(draw).catch(function(){el('status').textContent='Cannot reach the room calendar';});}
load();setInterval(load,20000);})();`;
