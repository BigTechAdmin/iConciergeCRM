import { KbCommunityPanel, KbResidentFeedback } from './CrmScreens2';
import { useEffect, useRef, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api, auth } from './api';
import { grants } from './permissions';
import { MUT, StatusChip, fmtDate, fmtDateTime, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { KbQuickFavorites } from './KbQuickFavorites';
import { Drawer } from './Drawer';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { KpiTiles, DashCard, DashTwoCol, SplitMeter, DIcon, SERIES, KpiTile } from './DashKit';
import { DataGrid, GridCol, emptyState, EmptyStateLink } from './DataGrid';
import { CustomerTypeahead, CustomerPick } from './CustomerTypeahead';
/* THE ARTICLE'S FILE. `GET /api/records/file/knowledge_base/:id` has always
 * answered and nothing rendered it: the attachment list below is the article's
 * own, and says nothing about what each document is filed under or how long it
 * is kept. A knowledge-base article is a record like any other. One component
 * draws every register's file; see FileDocuments.tsx. */
import { FileDocuments, fmtSize } from './FileDocuments';
import { CappedRegisterNotice, countUnavailable, type CountState } from './CappedRegisterNotice';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

/* Knowledge Base — corporate knowledge articles with a split internal (staff) and
 * external (customer-facing) body, favourites, attachments, AI generation from a
 * URL, and one-click email to a customer as formatted HTML. */

export const KB_TABS = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'articles', label: 'Articles' },
  { key: 'favorites', label: 'My Favourites' },
  { key: 'categories', label: 'Categories' },
  { key: 'resident-feedback', label: 'Resident Feedback' },
];

/* THE ARTICLE'S STATUS CHIP IS NOW THE SHARED ONE. It used to be a private
   `Badge` over a private three-entry table, and the reason it is worth a note is
   the reason the shared chip exists at all:

     • Its shape — radius 20, 2px/9px, 11.5px, 700, through chipColors() — was
       already character for character the shared CHIP_SHAPE, so the geometry and
       the opaque fill are unchanged. That opacity matters here specifically:
       this chip is also drawn in the article drawer's SUBTITLE, which sits on the
       brand-coloured header bar, and a translucent `c + '22'` fill let the header
       show straight through ("Published" measured 1.330:1 on the composited
       render). chipColors() gives the same appearance on white and an opaque
       fill, so the chip carries its own background wherever it is drawn.
     • Its colours were `published` #117937 and `archived` #5f6672, which are
       exactly this kit's `good` and `neutral`. The one thing that moves is
       `draft`, which drew #945f06 here — one of the nine ambers ui.ts counted —
       while the shared map reads `draft` as neutral, the same as Payroll and
       Venue already draw it. An unpublished article is not "needs attention",
       and one word drawing amber in this register and grey in the next one is
       the finding, not a feature of it.

   `StatusChip`'s default label opens underscores out and capitalises, which is
   what the private table spelled out by hand, and an unknown status falls back
   to neutral with its own word, which is what the private fallback did. */
function Star({ on }: { on: boolean }) { return <span className={`lg-inline-flex ${(on) ? 'lg-kb-workspace__span-i1--v1a' : 'lg-kb-workspace__span-i1--v1b'}`}><DIcon k={on ? 'star' : 'star-o'} size={16} /></span>; }

export function KbWorkspace({ tab = 'dashboard', canEdit = true, onNavTab }: { tab?: string; canEdit?: boolean; onNavTab?: (k: string) => void }) {
  const label = (KB_TABS.find((x) => x.key === tab) || KB_TABS[0]).label;
  const go = (k: string) => onNavTab?.(k);
  return (
    <div className="lg-app">
      {/* Favourites sit in the title bar, beside its other control (13 November
          staff testing: the button floated over the open-tabs strip). */}
      <ScreenTitleBar {...moduleHeader('Knowledge Base', label)}><KbQuickFavorites /></ScreenTitleBar>
      <div className="lg-p-5">
        {tab === 'dashboard' && <Dashboard go={go} />}
        {tab === 'articles' && <Articles canEdit={canEdit} />}
        {/* Favourites' empty state names the Articles tab, which is this same
            module, so it is handed the module's own tab navigation. `onNavTab`
            is optional, and a link that silently does nothing is worse than
            none, so the sentence stands alone when it was not supplied. */}
        {tab === 'favorites' && <Articles canEdit={canEdit} favoritesOnly onGoArticles={onNavTab ? () => onNavTab('articles') : null} />}
        {tab === 'categories' && <><Categories canEdit={canEdit} /><KbApprovalSettings /></>}
        {tab === 'resident-feedback' && <KbResidentFeedback />}
      </div>
    </div>
  );
}

// ---- a small rich-text editor (contentEditable + toolbar) -------------------
export function RichText({ value, onChange, minHeight = 160 }: { value: string; onChange: (html: string) => void; minHeight?: number }) {
  const confirm = useConfirm();
  const ref = useRef<HTMLDivElement | null>(null);
  // Sync the editor from `value` on mount AND whenever it changes externally
  // (e.g. an existing article's body loading in after the drawer opens). We skip
  // the sync while the field is focused so we never clobber what the user is
  // actively typing. Without the [value] dependency, an async-loaded body would
  // never appear and a subsequent save would wipe the article. */
  useEffect(() => {
    const el = ref.current;
    /* Build 39: text written before a field became formatted (plain lines) keeps its line breaks. */
    const html = /<[a-z][^>]*>/i.test(value || '') ? (value || '') : (value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
    if (el && document.activeElement !== el && el.innerHTML !== html) el.innerHTML = html;
  }, [value]);
  const cmd = (c: string, v?: string) => { document.execCommand(c, false, v); ref.current?.focus(); onChange(ref.current?.innerHTML || ''); };
  /* The one prompt in this editor, and the one place a scheme has to be
     checked: a link a council puts in a knowledge base article is shown to
     residents, and `javascript:` in an href is not a typo to accept quietly.
     The prompt accepted anything at all. */
  const link = async () => {
    const url = await confirm.ask({
      title: 'Add a link',
      consequence: 'The selected words become a link. Residents can see knowledge base articles, so link only to pages you are happy for them to open.',
      confirmLabel: 'Add the link',
      reason: {
        label: 'Web address', placeholder: 'https://council.nsw.gov.au/waste',
        requiredMessage: 'Enter the web address the link should open.',
        validate: (x) => (/^https?:\/\//i.test(x.trim())
          ? null
          : 'Links have to start with http:// or https://. Anything else is refused, because a link in a published article is opened by residents.'),
      },
    });
    if (url) cmd('createLink', url.trim());
  };
  /* A toolbar button whose visible label is a GLYPH ("¶") has no accessible name
     worth the word: `title` becomes the DESCRIPTION in Chromium, not the name,
     so a screen reader announced "pilcrow" and a voice-control user had nothing
     to say. Such a button gets the real words in `aria-label` and the glyph is
     marked `aria-hidden` so it cannot creep back into the name. Buttons whose
     label is already words or letters ("B", "H2", "Link") are left exactly as
     they are: an `aria-label` that did not contain the visible text would be a
     2.5.3 Label in Name failure in place of the one being fixed. */
  const btn = (label: string, action: () => void, title: string) => {
    const glyph = !/[a-z0-9]/i.test(label);
    return <button type="button" title={title} aria-label={glyph ? title : undefined} onMouseDown={(e) => e.preventDefault()} onClick={action} className="lg-pointer lg-fs-md lg-fw-700 lg-kb-workspace__rich-text-btn lg-kb-workspace__button-i2">{glyph ? <span aria-hidden="true">{label}</span> : label}</button>;
  };
  return (
    <div className="lg-kb-workspace__rich-text-card">
      <div className="lg-flex lg-gap-1 lg-p-2 lg-wrap lg-kb-workspace__rich-text-panel">
        {btn('B', () => cmd('bold'), 'Bold')}{btn('I', () => cmd('italic'), 'Italic')}
        {btn('H2', () => cmd('formatBlock', 'H2'), 'Heading')}{btn('H3', () => cmd('formatBlock', 'H3'), 'Subheading')}
        {btn('¶', () => cmd('formatBlock', 'P'), 'Paragraph')}{btn('• List', () => cmd('insertUnorderedList'), 'Bulleted list')}
        {btn('1. List', () => cmd('insertOrderedList'), 'Numbered list')}{btn('Link', link, 'Insert link')}{btn('Clear', () => cmd('removeFormat'), 'Clear formatting')}
      </div>
      <div ref={ref} contentEditable suppressContentEditableWarning onInput={() => onChange(ref.current?.innerHTML || '')}
        className="lg-fs-base lg-kb-workspace__rich-text-box lg-kb-workspace__div-i3" style={cssVars({ '--lg-kb-workspace-i3-min-height': cssPx(minHeight) })} />
      {confirm.node}
    </div>
  );
}

// ---- Dashboard --------------------------------------------------------------
function Dashboard({ go }: { go: (t: string) => void }) {
  const [d, setD] = useState<any>(null);
  /* Swallowed: a failed dashboard read left "Loading..." on screen for good,
     with nothing said about why the numbers never arrived. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.kbDashboard().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(`The knowledge base figures could not be loaded, so none are shown. ${e?.message || ''}`.trim()); }); }, []);
  if (err) return <div className="lg-err" role="alert">{err}</div>;
  if (!d) return <div className="lg-text-muted">Loading…</div>;
  const total = Number(d.total) || 0, published = Number(d.published) || 0, draft = Number(d.draft) || 0;
  // The three statuses are draft/published/archived, so archived is exactly the remainder.
  const archived = Math.max(0, total - published - draft);
  const tiles: KpiTile[] = [
    { label: 'Articles', value: d.total, onClick: () => go('articles') },
    { label: 'Published', value: d.published, severity: 'good', onClick: () => go('articles') },
    { label: 'Drafts', value: d.draft, onClick: () => go('articles') },
    { label: 'AI-generated', value: d.ai, onClick: () => go('articles') },
    { label: 'Total views', value: d.views },
    { label: 'My favourites', value: d.myFavorites, onClick: () => go('favorites') },
  ];
  return (
    <div>
      <KpiTiles items={tiles} />
      <DashTwoCol
        main={
          <DashCard title="One source of truth, two audiences">
            <Lead tone="plain" className="lg-kb-workspace__lead-i4">Every article has an <b>internal</b> version (full corporate knowledge for staff) and an <b>external</b> version (what a customer may see). Staff read the internal detail, then email the customer-friendly version as formatted HTML in one click. Articles can be favourited, carry attachments, and be generated from a web page with AI.</Lead>
            <div className="lg-mt-3"><button className="lg-btn" onClick={() => go('articles')}>Browse articles →</button></div>
          </DashCard>
        }
        rail={
          <DashCard title="Article status" sub="published · draft · archived">
            {total ? <SplitMeter parts={[
              { label: 'Published', value: published, color: SERIES.aqua, onClick: () => go('articles') },
              { label: 'Drafts', value: draft, color: SERIES.orange, onClick: () => go('articles') },
              { label: 'Archived', value: archived, color: MUT },
            ]} /> : <div className="lg-text-muted lg-fs-md">No articles yet.</div>}
          </DashCard>
        }
      />
    </div>
  );
}

// ---- Articles list ----------------------------------------------------------
function Articles({ canEdit, favoritesOnly, onGoArticles }: { canEdit: boolean; favoritesOnly?: boolean; onGoArticles?: (() => void) | null }) {
  const [rows, setRows] = useState<any[]>([]); const [cats, setCats] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | 'new' | null>(null); const [view, setView] = useState<string | null>(null);
  const [emailFor, setEmailFor] = useState<{ id: string; title: string } | null>(null);
  const [delFor, setDelFor] = useState<any | null>(null); const [delBusy, setDelBusy] = useState(false); const [delErr, setDelErr] = useState<string | null>(null);
  async function doDelete() { if (!delFor) return; setDelBusy(true); setDelErr(null); try { await api.deleteKbArticle(delFor.id); setDelFor(null); load(); } catch (e: any) { setDelErr(e.message || 'Could not delete.'); } finally { setDelBusy(false); } }
  /* `.catch(() => setRows([]))` drew an empty register over a refused or broken
     read, which is indistinguishable from a council with no articles. The
     grid's own error cell says so instead. */
  const [listErr, setListErr] = useState<string | null>(null);
  const load = () => api.kbArticles({ favoritesOnly: favoritesOnly ? '1' : undefined }).then((r) => { setRows(r); setListErr(null); }).catch((e: any) => { setRows([]); setListErr(`The articles could not be loaded, so none are listed. ${e?.message || ''}`.trim()); });
  /* The register returns 500 articles and the grid filters THOSE in the browser, and
     this is the one capped register in the product where the cap and the purpose are
     in direct opposition. Every other one is a record of what happened; this exists
     so an officer with a resident on the phone can find the answer, and an article
     that cannot be found does not exist. Worse, it is ordered favourites first and
     then by last change, so the articles that fall off are the settled ones nobody
     has had to correct - the good ones. A well-maintained knowledge base hides its
     best content first.
     Counted for the same user, because "my favourites" filters on a per-user join. */
  const [count, setCount] = useState<CountState>(null);
  useEffect(() => {
    api.kbCategories().then(setCats).catch((e: any) => setListErr(`The categories could not be loaded. ${e?.message || ''}`.trim()));
    load();
    api.kbArticlesCount({ favoritesOnly: favoritesOnly ? '1' : undefined }).then(setCount).catch(() => setCount(countUnavailable()));
  }, []); // eslint-disable-line
  /* Favouriting had no catch at all, so a refused toggle skipped the reload and
     the star stayed exactly as it was with nothing said. */
  const [favErr, setFavErr] = useState<string | null>(null);
  async function toggleFav(a: any) {
    try { await api.kbFavorite(a.id, !a.isFavorite); setFavErr(null); load(); }
    catch (e: any) { setFavErr(`That favourite could not be changed. ${e?.message || ''}`.trim()); }
  }
  // Searching is done through the per-column filter row (Title / Category / Status),
  // the same as every other search screen — no separate search box on the toolbar.
  const cols: GridCol[] = [
    { key: 'title', label: 'Title', render: (a) => <span className="lg-fw-700 lg-kb-workspace__color-blue-850">{a.isFavorite && <span className="lg-text-warning lg-inline-flex lg-mr-1 lg-kb-workspace__vertical-align-neg-2px"><DIcon k="star" size={12} /></span>}{a.title}{a.isAiGenerated && <span className="lg-fs-sm lg-fw-600 lg-kb-workspace__color-info"> AI</span>}</span> },
    { key: 'category', label: 'Category', render: (a) => a.category ? `${a.parentCategory ? a.parentCategory + ' › ' : ''}${a.category}` : '—' },
    { key: 'status', label: 'Status', render: (a) => <StatusChip status={a.status} />, value: (a) => a.status },
    { key: 'attachmentCount', label: 'Files', width: 60, filter: false, render: (a) => a.attachmentCount > 0 ? a.attachmentCount : '' },
    { key: 'articleNumber', label: 'Reference', width: 90 },
  ];
  const actions = [
    { label: 'View', onClick: (a: any) => setView(a.id) },
    { label: 'Email to customer', onClick: (a: any) => setEmailFor({ id: a.id, title: a.title }) },
    { label: 'Add to favourites', onClick: (a: any) => toggleFav(a), hide: (a: any) => !!a.isFavorite },
    { label: 'Remove from favourites', onClick: (a: any) => toggleFav(a), hide: (a: any) => !a.isFavorite },
    { label: 'Edit', onClick: (a: any) => setEdit(a), hide: () => !canEdit },
    { label: 'Delete', onClick: (a: any) => { setDelErr(null); setDelFor(a); }, hide: () => !canEdit, danger: true },
  ];
  const toolbarExtra = canEdit ? <button className="lg-btn--ghost" onClick={() => setEdit({ mode: 'ai' })}>Generate with AI</button> : undefined;
  return (
    <div>
      {favErr && <div className="lg-err" role="alert">{favErr}</div>}
      <CappedRegisterNotice shown={rows.length} count={count} noun="articles"
        advice={<>Your starred articles are shown first, so nothing you rely on daily is hidden, and starring the ones you use keeps them here. What is missing is the settled older material, and a search of every article is not yet wired into this screen, so do not conclude from a filter here that an answer has never been written up. Ask whoever maintains the knowledge base.</>} />
      <DataGrid gridId={favoritesOnly ? 'kb_favorites' : 'kb_articles'} columns={cols} rows={rows} actions={actions}
        toolbarExtra={toolbarExtra} onRowClick={(a) => setView(a.id)} error={listErr}
        createLabel={canEdit ? 'New article' : undefined} onCreate={canEdit ? () => setEdit('new') : undefined}
        empty={favoritesOnly
          ? emptyState('You have not starred any articles.', <>Star an article on the <EmptyStateLink onGo={onGoArticles || null} label="Open the Articles tab">Articles tab</EmptyStateLink> and it appears here, so the answers you use at the counter every day are one click away.</>)
          : emptyState('No articles yet.', 'An article is a written answer staff give at the counter, with an internal version and a version that is safe to send a resident. Add one with New article above, or draft one from a page you already have with Generate with AI.')} />
      {edit && <ArticleEditor initial={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
      {view && <ArticleView id={view} canEdit={canEdit} onClose={() => setView(null)} onChanged={load} onEdit={(a) => { setView(null); setEdit(a); }} />}
      {emailFor && <EmailArticle id={emailFor.id} title={emailFor.title} publicAtts={[]} onClose={() => setEmailFor(null)} />}
      {delFor && <Drawer width={460} title="Delete article" onClose={() => setDelFor(null)}
        footer={<><button className="lg-btn--ghost" onClick={() => setDelFor(null)}>Cancel</button><button className="lg-btn lg-kb-workspace__button-i5" disabled={delBusy} onClick={doDelete}>{delBusy ? 'Deleting…' : 'Delete article'}</button></>}>
        <div className="lg-drawer-body">
          {delErr && <div className="lg-err" role="alert">{delErr}</div>}
          <p className="lg-fs-base lg-kb-workspace__line-height-16">Delete <b>{delFor.title}</b> ({delFor.articleNumber})? This removes the article and its attachments. This can’t be undone.</p>
        </div>
      </Drawer>}
    </div>
  );
}

// ---- Article editor ---------------------------------------------------------
function ArticleEditor({ initial, onClose, onSaved }: { initial: any; onClose: () => void; onSaved: () => void }) {
  const isAiStart = initial?.mode === 'ai';
  const [f, setF] = useState<any>(() => (initial === 'new' || isAiStart) ? { status: 'draft', tags: '', internalBody: '', externalBody: '' } : { ...initial });
  const [cats, setCats] = useState<any[]>([]);
  const [authors, setAuthors] = useState<any[]>([]);
  const [tab, setTab] = useState<'internal' | 'external'>('internal');
  const [gen, setGen] = useState<{ url: string; title: string; busy: boolean; msg: string | null }>({ url: '', title: '', busy: false, msg: null });
  const [showGen, setShowGen] = useState(isAiStart);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  /* Two forms, because the "generate from a web page" panel and the article
     itself are two presses with two different required fields, and one hook per
     press is what keeps "Still needed" talking about the button beside it. */
  const form = useDialogForm();
  const genForm = useDialogForm();
  /* THE DANGEROUS ONE. `api.kbArticle(id).then(setF).catch(() => {})` left the
     form holding the GRID ROW, which carries a title and a status but neither
     body, and pressing Save would have written that back over the article and
     emptied both. A failed read of the article itself now blocks the save and
     says why, rather than presenting a plausible-looking blank. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  /* The two pickers are a lesser case: the article's own categoryId and author
     are still in `f`, so an empty list misdraws them as "—" but a save that
     does not touch them keeps them. Say so rather than let somebody pick from
     an empty list believing it is this council's. */
  const [pickErr, setPickErr] = useState<string | null>(null);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  useEffect(() => {
    api.kbCategories().then(setCats).catch((e: any) => setPickErr(`The categories could not be loaded, so the category shown below is not this article's. ${e?.message || ''}`.trim()));
    api.kbAuthors().then(setAuthors).catch((e: any) => setPickErr(`The authors could not be loaded, so the author shown below is not this article's. ${e?.message || ''}`.trim()));
  }, []);
  useEffect(() => { if (typeof initial === 'object' && initial?.id) api.kbArticle(initial.id).then((a) => { setF(a); setLoadErr(null); }).catch((e: any) => setLoadErr(`This article could not be read, so the form below holds only what the list already showed, not the article itself. Saving it would empty the rest, so saving is switched off until it loads. ${e?.message || ''}`.trim())); }, []);
  // Two-level category picker: the stored categoryId is the leaf (sub-category if
  // one is chosen, otherwise the top-level category).
  const topCats = cats.filter((c) => !c.parentId);
  const selectedCat = cats.find((c) => c.id === f.categoryId);
  const selectedTopId = selectedCat ? (selectedCat.parentId || selectedCat.id) : '';
  const subCats = cats.filter((c) => c.parentId === selectedTopId);
  async function generate() {
    if (!gen.url) return; setGen((g) => ({ ...g, busy: true, msg: null }));
    try {
      const r = await api.kbGenerate({ url: gen.url, title: gen.title || undefined });
      setF((p: any) => ({ ...p, title: p.title || r.title, summary: r.summary, internalBody: r.internalBody, externalBody: r.externalBody, sourceUrl: r.sourceUrl, isAiGenerated: true }));
      setGen((g) => ({ ...g, busy: false, msg: `Draft generated (${r.engine === 'ai' ? 'AI' : 'auto-formatted'}). Review and edit before publishing.` }));
      setShowGen(false);
    } catch (e: any) { setGen((g) => ({ ...g, busy: false, msg: e.message || 'Could not generate.' })); }
  }
  async function save() {
    setBusy(true); setErr(null);
    try { const r: any = await api.saveKbArticle(f); if (!f.id && r?.id) setF((p: any) => ({ ...p, id: r.id })); onSaved(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }
  /* `busy || !!loadErr` is all that is left disabling the save button below, and
     both halves are legitimate rather than a hidden required field: `busy` is the
     double-submit guard, and `loadErr` is the "this article could not be read"
     sentence drawn at the top of the drawer, which says in so many words that
     saving is switched off until it loads, because saving now would write the
     grid row back over the article and empty both bodies. Neither is a field, so
     there is nothing to name and nowhere to put a cursor. Title's requiredness
     is now the form's job. */
  return (
    <Drawer title={f.id ? `Edit ${f.articleNumber || 'article'}` : 'New article'} onClose={onClose} width={760} initialFull
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy: busy || !!loadErr })} className="lg-btn">{busy ? 'Saving…' : 'Save article'}</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {loadErr && <div className="lg-err" role="alert">{loadErr}</div>}
      {pickErr && <div className="lg-err" role="alert">{pickErr}</div>}
      {(showGen) && (
        <div className="lg-p-4 lg-mb-4 lg-kb-workspace__article-editor-card">
          <div className="lg-fw-700 lg-mb-2 lg-kb-workspace__color-blue-600">Generate from a web page</div>
          <div className="lg-fs-md lg-mb-2 lg-kb-workspace__color-blue-650-4">Paste a URL (a council policy page, a gov guide…). We’ll read it and draft an internal + external article for you to edit.</div>
          {/* This panel labels its two boxes by placeholder rather than by a
              `<label>`, so the required marker goes in the placeholder too —
              the precedent the contributions rate and expense rows set. The
              accessible requirement is still on the control, from require(). */}
          <input {...genForm.require('url', 'Web page address', gen.url)} className="lg-input lg-mb-2" placeholder="https://… *" value={gen.url} onChange={(e) => setGen((g) => ({ ...g, url: e.target.value }))} />
          <input className="lg-input lg-mb-2" placeholder="Article title (optional)" value={gen.title} onChange={(e) => setGen((g) => ({ ...g, title: e.target.value }))} />
          {genForm.banner}
          <div className="lg-flex lg-gap-2 lg-items-center">
            <button {...genForm.saveButton(generate, { busy: gen.busy })} className="lg-btn">{gen.busy ? 'Reading the page…' : 'Generate draft'}</button>
            {genForm.whyDisabled}
            {gen.msg && <span className="lg-fs-md lg-kb-workspace__color-blue-600">{gen.msg}</span>}
          </div>
        </div>
      )}
      {!showGen && !f.id && !f.internalBody && <button className="lg-btn--ghost lg-mb-3" onClick={() => setShowGen(true)}>Generate from a URL instead</button>}
      <label className="lg-label" htmlFor={form.id('title')}>Title <RequiredMark /></label>
      <input {...form.require('title', 'Title', f.title)} className="lg-input" value={f.title || ''} onChange={(e) => set('title', e.target.value)} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Category</label>
          <select className="lg-input" value={selectedTopId} onChange={(e) => set('categoryId', e.target.value)}>
            <option value="">Not set</option>{topCats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select></div>
        <div className="lg-flex-1"><label className="lg-label">Sub-category</label>
          <select className="lg-input" value={selectedCat?.parentId ? f.categoryId : ''} disabled={!selectedTopId || subCats.length === 0} onChange={(e) => set('categoryId', e.target.value || selectedTopId)}>
            <option value="">{subCats.length ? '— none —' : '(no sub-categories)'}</option>{subCats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select></div>
        <div className="lg-flex-1"><label className="lg-label">Status</label><select className="lg-input" value={f.status || 'draft'} onChange={(e) => set('status', e.target.value)}>
          {/* Build 33 (item 12): with approval on, an article is published only once approved. */}
          <option value="draft">Draft</option>
          {f.status === 'submitted' && <option value="submitted">Waiting for approval</option>}
          {f.status === 'approved' && <option value="approved">Approved, not yet published</option>}
          {(!f.approvalRequired || ['approved', 'published'].includes(f.status)) && <option value="published">Published</option>}
          <option value="archived">Archived</option></select>
          {f.approvalRequired && !['approved', 'published'].includes(f.status) && <div className="lg-fs-sm lg-text-muted">Articles need approval before they are published. Save it, then use Submit for approval on the article.</div>}
          {f.approvalRequired && ['approved', 'submitted'].includes(f.status) && <div className="lg-fs-sm lg-text-muted">Changing the wording now sends it back to draft for approval again.</div>}</div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Author</label>
          <select className="lg-input" value={f.authorUserId || ''} onChange={(e) => set('authorUserId', e.target.value)}>
            <option value="">Not set</option>{authors.map((a) => <option key={a.id} value={a.id}>{a.name}{a.email ? ` (${a.email})` : ''}</option>)}
          </select></div>
        <div className="lg-flex-1"><label className="lg-label">Review date <span className="lg-text-muted lg-fw-400">(when to re-check)</span></label>
          <DateInput type="date" className="lg-input" value={(f.reviewDate || '').slice(0, 10)} onChange={(e) => set('reviewDate', e.target.value || null)} /></div>
      </div>
      <label className="lg-label">Summary <span className="lg-text-muted lg-fw-400">(shown in lists + email intro)</span></label>
      <textarea className="lg-input lg-kb-workspace__min-height-46px" value={f.summary || ''} onChange={(e) => set('summary', e.target.value)} />
      <label className="lg-label">Tags / keywords <span className="lg-text-muted lg-fw-400">(comma-separated)</span></label>
      <input className="lg-input" value={f.tags || ''} onChange={(e) => set('tags', e.target.value)} />
      <label className="lg-label">Website URL <span className="lg-text-muted lg-fw-400">(source or related page)</span></label>
      <input className="lg-input" value={f.sourceUrl || ''} onChange={(e) => set('sourceUrl', e.target.value)} placeholder="https://…" />

      <div className="lg-flex lg-gap-2 lg-kb-workspace__article-editor-box">
        {(['internal', 'external'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`lg-pointer lg-fs-base lg-kb-workspace__article-editor-btn ${(tab === t) ? 'lg-kb-workspace__button-i6--v1a' : 'lg-kb-workspace__button-i6--v1b'}`}>
            {t === 'internal' ? 'Internal (staff)' : 'External (customer)'}
          </button>
        ))}
      </div>
      {tab === 'internal'
        ? <><div className="lg-hint">Full corporate knowledge — never emailed to customers.</div><RichText value={f.internalBody || ''} onChange={(v) => set('internalBody', v)} /></>
        : <><div className="lg-hint">Plain-English version a customer may see / be emailed.</div><RichText value={f.externalBody || ''} onChange={(v) => set('externalBody', v)} /></>}

      {f.id && <Attachments articleId={f.id} />}
      {f.id && <KbCommunityPanel articleId={f.id} />}
    </Drawer>
  );
}

function Attachments({ articleId }: { articleId: string }) {
  const [rows, setRows] = useState<any[]>([]);
  /* Every one of these was silent. An empty list read as "no attachments", an
     upload that the server refused left the list unchanged with nothing said,
     and the shareable-with-customers tick box sprang back to where it was as
     though the officer had not touched it. A refused change to that tick is
     the one that matters: it decides whether a document can be sent out. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.kbAttachments(articleId).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(`The attachments could not be loaded, so none are listed. ${e?.message || ''}`.trim()); });
  useEffect(() => { load(); }, [articleId]);
  function upload(file?: File) {
    if (!file) return;
    const rd = new FileReader();
    rd.onload = async () => {
      try { await api.kbAddAttachment(articleId, { filename: file.name, contentType: file.type, dataBase64: String(rd.result) }); setErr(null); load(); }
      catch (e: any) { setErr(`“${file.name}” was not attached. ${e?.message || ''}`.trim()); }
    };
    rd.readAsDataURL(file);
  }
  return (
    <div className="lg-mt-4 lg-pt-3 lg-kb-workspace__border-top-1px-solid-brand-edge">
      <div className="lg-fw-700 lg-text-brand lg-mb-2">Attachments</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {rows.map((a) => (
        <div key={a.id} className="lg-flex lg-gap-3 lg-items-center lg-fs-md lg-kb-workspace__attachments-box">
          <span className="lg-text-muted lg-inline-flex"><DIcon k={a.isImage ? 'image' : 'paperclip'} size={15} /></span> <a href={api.kbAttachmentUrl(a.id)} target="_blank" rel="noreferrer" className="lg-flex-1 lg-kb-workspace__color-blue-750">{a.filename}</a>
          <label className="lg-fs-sm lg-text-muted lg-flex lg-gap-1 lg-items-center"><input type="checkbox" checked={a.isPublic} onChange={async (e) => { const want = e.target.checked; try { await api.kbSetAttachmentPublic(a.id, want); setErr(null); load(); } catch (ex: any) { setErr(`“${a.filename}” is still ${a.isPublic ? 'shareable with customers' : 'internal only'}, the change was refused. ${ex?.message || ''}`.trim()); load(); } }} /> shareable with customers</label>
          <button className="lg-btn--ghost lg-fs-sm lg-kb-workspace__padding-sp-1-sp-2 lg-kb-workspace__button-i7" aria-label={`Remove ${a.filename}`} onClick={async () => { try { await api.kbDeleteAttachment(a.id); setErr(null); load(); } catch (ex: any) { setErr(`“${a.filename}” was not removed. ${ex?.message || ''}`.trim()); } }}>×</button>
        </div>
      ))}
      <input type="file" onChange={(e) => upload(e.target.files?.[0])} className="lg-fs-md lg-mt-2" />
    </div>
  );
}

/* Build 33 (item 12): whether articles need approval before they are published,
   and whether an author may approve their own. Changed by administrators. */
function KbApprovalSettings() {
  const [s, setS] = useState<any>(null);
  const [admin, setAdmin] = useState(false);
  const [msg, setMsg] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.kbApprovalSettings().then(setS).catch((e: any) => setErr(String(e?.message || e))); auth.me().then((u: any) => setAdmin(grants(u?.permissions, 'admin.config'))).catch(() => setAdmin(false)); }, []);
  if (!s) return err ? <div className="lg-err lg-mt-4" role="alert">{err}</div> : null;
  const save = async (next: any) => { setErr(null); setMsg(null); try { setS(await api.kbSaveApprovalSettings(next)); setMsg('Approval settings saved.'); } catch (e: any) { setErr(String(e?.message || e)); } };
  return (
    <section className="lg-mt-5" aria-labelledby="kb-approval-h">
      <h3 id="kb-approval-h">Approval before publishing</h3>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {msg && <div className="lg-fs-md" role="status">{msg}</div>}
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={!!s.approvalRequired} disabled={!admin} onChange={(e) => void save({ ...s, approvalRequired: e.target.checked })} /> Articles must be approved before they are published</label>
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-1"><input type="checkbox" checked={!!s.authorMayApprove} disabled={!admin || !s.approvalRequired} onChange={(e) => void save({ ...s, authorMayApprove: e.target.checked })} /> An author may approve their own article</label>
      <div className="lg-fs-sm lg-text-muted lg-mt-1">Approving needs the Approve articles permission in Users and Roles, which is separate from editing. With approval off, articles are drafted and published as before.{admin ? '' : ' Only an administrator can change these settings.'}</div>
    </section>
  );
}

// ---- Article viewer ---------------------------------------------------------
export function ArticleView({ id, canEdit, onClose, onChanged, onEdit }: { id: string; canEdit: boolean; onClose: () => void; onChanged: () => void; onEdit: (a: any) => void }) {
  const [a, setA] = useState<any>(null); const [tab, setTab] = useState<'internal' | 'external'>('internal');
  const [emailing, setEmailing] = useState(false);
  /* Swallowed: a failed read left the drawer saying "Loading..." for ever, and
     the favourite toggle had no catch at all, so a refused one changed nothing
     and said nothing. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.kbArticle(id).then((r) => { setA(r); setErr(null); }).catch((e: any) => setErr(`This article could not be read, so none of it is shown. ${e?.message || ''}`.trim()));
  useEffect(() => { load(); }, [id]);
  /* Build 33 (item 12): approving is its own permission. */
  const [canApprove, setCanApprove] = useState(false);
  const [sendingBack, setSendingBack] = useState(false);
  const [backNote, setBackNote] = useState('');
  useEffect(() => { auth.me().then((u: any) => setCanApprove(grants(u?.permissions, 'kb.approve'))).catch(() => setCanApprove(false)); }, []);
  const approvalAct = async (fn: () => Promise<any>, _m: string) => { try { await fn(); setErr(null); load(); onChanged(); } catch (e: any) { setErr(String(e?.message || e)); } };
  if (err && !a) return <Drawer title="Article" onClose={onClose}><div className="lg-err" role="alert">{err}</div></Drawer>;
  if (!a) return <Drawer title="Article" onClose={onClose}><div className="lg-text-muted">Loading…</div></Drawer>;
  async function toggleFav() {
    try { await api.kbFavorite(id, !a.isFavorite); setErr(null); load(); onChanged(); }
    catch (e: any) { setErr(`That favourite could not be changed. ${e?.message || ''}`.trim()); }
  }
  const body = tab === 'internal' ? a.internalBody : a.externalBody;
  const publicAtts = (a.attachments || []).filter((x: any) => x.isPublic);
  return (
    <Drawer title={a.title} subtitle={<span className="lg-ml-2"><StatusChip status={a.status} /></span>} onClose={onClose} width={760} initialFull
      footer={<div className="lg-flex lg-gap-2 lg-wrap">
        {/* Build 33 (item 12): the approval actions. */}
        {canEdit && a.approvalRequired && a.status === 'draft' && <button className="lg-btn" onClick={() => approvalAct(() => api.kbSubmit(id), 'Submitted for approval.')}>Submit for approval</button>}
        {canApprove && a.status === 'submitted' && <>
          <button className="lg-btn" onClick={() => approvalAct(() => api.kbApprove(id, { publish: true }), 'Approved and published.')}>Approve and publish</button>
          <button className="lg-btn--ghost" onClick={() => approvalAct(() => api.kbApprove(id, {}), 'Approved.')}>Approve</button>
          <button className="lg-btn--ghost" onClick={() => setSendingBack(true)}>Send back</button></>}
        {canEdit && a.status === 'approved' && <button className="lg-btn" onClick={() => approvalAct(() => api.saveKbArticle({ ...a, status: 'published' }), 'Published.')}>Publish</button>}
        <button className="lg-btn--ghost" onClick={toggleFav}><Star on={a.isFavorite} /> {a.isFavorite ? 'Favourited' : 'Favourite'}</button>
        <button className="lg-btn" onClick={() => setEmailing(true)}>Email to customer</button>
        {canEdit && <button className="lg-btn--ghost" onClick={() => onEdit(a)}>Edit</button>}
      </div>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fs-md lg-text-muted lg-mb-1">{a.articleNumber} · {a.parentCategory ? `${a.parentCategory} › ` : ''}{a.category || 'Uncategorised'}{a.author ? ` · by ${a.author}` : ''} · {a.viewCount} views · updated {fmtDate(a.updatedAt)}{a.isAiGenerated ? ' · AI-generated' : ''}{a.reviewDate ? ` · review ${fmtDate(a.reviewDate)}` : ''}</div>
      {a.reviewDue && <div className="lg-fs-sm lg-fw-700 lg-mb-2 lg-inline-flex lg-items-center lg-gap-1 lg-kb-workspace__article-view-card"><DIcon k="warning" size={13} /> Due for review</div>}
      {a.sourceUrl && <div className="lg-hint lg-mb-2" >Website: <a href={a.sourceUrl} target="_blank" rel="noreferrer">{a.sourceUrl}</a></div>}
      {a.summary && <div className="lg-fs-base lg-mb-3 lg-kb-workspace__color-blue-750">{a.summary}</div>}
      {(a.approvals || []).length > 0 && <details className="lg-mb-3" open={a.status === 'submitted' || (a.approvals || []).some((x: any) => x.action === 'sent_back' && a.status === 'draft')}>
        <summary className="lg-fs-md lg-fw-700">Approval history</summary>
        <ul className="lg-fs-md">{a.approvals.map((x: any) => <li key={x.id}>{({ submitted: 'Submitted for approval', approved: 'Approved', sent_back: 'Sent back', published: 'Published', archived: 'Archived', withdrawn: 'Back to draft' } as any)[x.action] || x.action} by {x.actedBy || 'someone'}, {fmtDateTime(x.actedAt)}{x.comment ? `: ${x.comment}` : ''}</li>)}</ul>
      </details>}
      {sendingBack && <div className="lg-mb-3">
        <label className="lg-label" htmlFor="kb-sendback">What needs to change<RequiredMark /></label>
        <textarea id="kb-sendback" className="lg-input" value={backNote} onChange={(e) => setBackNote(e.target.value)} />
        <div className="lg-flex lg-gap-2 lg-mt-2"><button className="lg-btn" onClick={() => { if (!backNote.trim()) { setErr('Say what needs to change.'); return; } void approvalAct(() => api.kbSendBack(id, backNote.trim()), 'Sent back to the author.').then(() => { setSendingBack(false); setBackNote(''); }); }}>Send back</button>
          <button className="lg-btn--ghost" onClick={() => setSendingBack(false)}>Cancel</button></div>
      </div>}
      <div className="lg-flex lg-gap-2 lg-kb-workspace__article-view-box">
        {(['internal', 'external'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`lg-pointer lg-fs-base lg-kb-workspace__article-editor-btn ${(tab === t) ? 'lg-kb-workspace__button-i8--v1a' : 'lg-kb-workspace__button-i8--v1b'}`}>
            {t === 'internal' ? 'Internal (staff)' : 'External (customer)'}
          </button>
        ))}
      </div>
      {body ? <div className="lg-fs-base lg-kb-workspace__article-view-box-2" dangerouslySetInnerHTML={{ __html: body }} />
        : <div className="lg-text-muted">No {tab} content.</div>}
      {/* =============== WHAT EACH TAB IS FOR, AND WHY THE DOCUMENTS DIFFER
          These are not two layouts of one article. The internal tab is the
          officer's view of a council RECORD. The external tab is what this
          article looks like TO THE CUSTOMER, and it is what an officer reads
          down before pressing "Email to customer".

          So the RECORDS CLASSIFICATION AND THE FILE do not belong on the
          external tab, and used to be drawn on both. A retention class, a
          disposal authority and a trigger date are the council's own filing
          decisions; putting them under a heading that says "External
          (customer)" states that the customer is being shown them, which is
          wrong and is the kind of wrong an officer then acts on. They stay on
          the internal tab, where that work is actually done.

          THE DOCUMENTS DO BELONG, and that is the half that was missing. A
          customer told "the form is attached" has to be able to see the form,
          so the external tab lists the documents the customer actually gets —
          the ones marked shareable, which is the same set "Email to customer"
          sends — with nothing filed, classified or actionable around them.

          AND IT SAYS WHAT IT IS NOT SHOWING. An internal document silently
          absent would leave an officer believing the customer can see something
          they cannot: an absence answering two different questions the same
          way, which is the fault this product keeps removing. The COUNT is
          named and the filenames are not, because a filename is exactly what
          must not appear on a customer-facing preview. */}
      {tab === 'internal' ? (
        <>
          {(a.attachments || []).length > 0 && (
            <div className="lg-mt-4 lg-pt-3 lg-kb-workspace__border-top-1px-solid-brand-edge">
              <div className="lg-fw-700 lg-text-brand lg-mb-2">Attachments</div>
              {a.attachments.map((x: any) => <div key={x.id} className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-kb-workspace__padding-sp-1-0"><span className="lg-text-muted lg-inline-flex"><DIcon k={x.isImage ? 'image' : 'paperclip'} size={15} /></span> <a href={api.kbAttachmentUrl(x.id)} target="_blank" rel="noreferrer">{x.filename}</a> {x.isPublic ? <span className="lg-text-success lg-fs-sm">· shareable</span> : <span className="lg-text-muted lg-fs-sm">· internal</span>}</div>)}
            </div>
          )}
          {/* ---- THE FILE, WITH WHAT EACH DOCUMENT IS FILED UNDER -------------
              The list above is the article's own attachments and their shareable
              flag, which is what this screen edits. This is the same documents as
              a records FILE — classification, retention, and anything raised on
              the article. `canEdit` is not passed: `file.canFile` comes back from
              the server, out of the same map the uploader enforces. */}
          <div className="lg-mt-4 lg-pt-3 lg-kb-workspace__border-top-1px-solid-brand-edge">
            <FileDocuments register="knowledge_base" recordId={id} title="Documents on this article’s file" />
          </div>
        </>
      ) : (
        <CustomerDocuments atts={a.attachments || []} />
      )}
      {emailing && <EmailArticle id={id} title={a.title} publicAtts={publicAtts} onClose={() => setEmailing(false)} />}
    </Drawer>
  );
}

/* ---- THE DOCUMENTS A CUSTOMER GETS -----------------------------------------
 *
 * The external tab's answer to "what is attached to this?", and deliberately a
 * different component from FileDocuments rather than the same one with pieces
 * switched off. They answer different questions. FileDocuments answers "how is
 * this filed, under what authority, and when is it destroyed", which is an
 * officer's question about a council record. This answers "what will the
 * customer be able to open", which has no classification in it at all.
 *
 * Building it as a flag on the other one would have left the records columns,
 * the classification facet and the "File elsewhere" action one boolean away
 * from a customer-facing screen for ever.
 *
 * SHAREABLE IS THE SAME FLAG THE EMAIL USES — property.kb_attachment.is_public,
 * which is what `publicAtts` hands EmailArticle — so this list cannot disagree
 * with what actually gets sent. That is the whole point of reading the one
 * flag: a preview that shows a document the email would not attach is worse
 * than no preview.
 */
function CustomerDocuments({ atts }: { atts: any[] }) {
  const shared = atts.filter((x) => x.isPublic);
  const heldBack = atts.length - shared.length;
  return (
    <div className="lg-mt-4 lg-pt-3 lg-kb-workspace__border-top-1px-solid-brand-edge">
      <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-mb-2 lg-kb-workspace__letter-spacing-04px">
        Documents the customer can open
      </div>
      {shared.length === 0 ? (
        <div className="lg-fs-md lg-text-muted lg-kb-workspace__customer-documents-card">
          {atts.length === 0
            ? 'Nothing is attached to this article, so the customer receives the words above and no documents.'
            : 'Nothing on this article is marked shareable, so the customer receives the words above and no documents.'}
        </div>
      ) : (
        <div>
          {shared.map((x) => (
            <div key={x.id} className="lg-fs-base lg-flex lg-items-center lg-gap-2 lg-kb-workspace__customer-documents-box">
              <span className="lg-text-muted lg-inline-flex"><DIcon k={x.isImage ? 'image' : 'paperclip'} size={16} /></span>
              <a href={api.kbAttachmentUrl(x.id)} target="_blank" rel="noreferrer" className="lg-flex-1">{x.filename}</a>
              <span className="lg-text-muted lg-fs-sm">{fmtSize(x.byteSize)}</span>
            </div>
          ))}
        </div>
      )}
      {/* NAMED, NOT LISTED. The officer has to know the customer is not getting
          everything on the article, or they will tell somebody to open a
          document that was never sent to them. The filenames stay out: a
          filename is often the most revealing thing about an internal document,
          and this is the customer-facing half of the screen. The internal tab
          lists them in full, which is where that belongs. */}
      {heldBack > 0 && (
        <div className="lg-fs-md lg-text-muted lg-mt-3">
          {heldBack === 1
            ? 'One further document on this article is marked internal, so the customer does not get it.'
            : `${heldBack} further documents on this article are marked internal, so the customer does not get them.`}
          {' '}They are on the Internal (staff) tab, with how the article is classified and when it is destroyed.
        </div>
      )}
    </div>
  );
}

// ---- Email an article to a customer -----------------------------------------
function EmailArticle({ id, title, onClose }: { id: string; title: string; publicAtts: any[]; onClose: () => void }) {
  const [to, setTo] = useState(''); const [audience, setAudience] = useState('external');
  const [pick, setPick] = useState<CustomerPick | null>(null);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const [preview, setPreview] = useState<string>('');
  /* Swallowed: a failed preview drew an EMPTY preview pane, which reads as an
     article with nothing in it, and the officer could still press Send. */
  useEffect(() => { api.kbEmailPreview(id, audience).then((r) => { setPreview(r.html); setErr(null); }).catch((e: any) => { setPreview(''); setErr(`The preview could not be produced, so what is below is not what would be sent. ${e?.message || ''}`.trim()); }); }, [audience]);
  async function send() {
    setBusy(true); setErr(null); setMsg(null);
    try { const r: any = await api.kbEmailArticle(id, { to, audience }); if (r?.sent) setMsg('Email sent.'); else setErr(r?.reason || 'Email is not set up.'); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <Drawer title={`Email — ${title}`} onClose={onClose} width={620}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Close</button>{form.whyDisabled}<button {...form.saveButton(send, { busy })} className="lg-btn">{busy ? 'Sending…' : 'Send email'}</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {msg && <div className="lg-mb-3 lg-fs-md lg-kb-workspace__email-article-card" role="status">{msg}</div>}
      <label className="lg-label">Send to customer</label>
      <CustomerTypeahead value={pick} placeholder="Search customers by name, ID, email or mobile…"
        onChange={(v) => { setPick(v); setTo(v?.email || ''); }} />
      {pick && !pick.email && <div className="lg-hint lg-kb-workspace__color-orange-650-2">This customer has no email on file — enter one below or add it to their record.</div>}
      <label className="lg-label lg-mt-3" htmlFor={form.id('to')}>Recipient email<RequiredMark /> {pick && <span className="lg-fw-400 lg-text-muted">· from the selected customer, editable</span>}</label>
      <input {...form.require('to', 'Recipient email', to)} className="lg-input" type="email" placeholder="customer@example.com" value={to} onChange={(e) => setTo(e.target.value)} />
      <label className="lg-label">Which version to send</label>
      <select className="lg-input" value={audience} onChange={(e) => setAudience(e.target.value)}>
        <option value="external">External (customer-friendly) — recommended</option>
        <option value="internal">Internal (staff) — full detail</option>
      </select>
      <div className="lg-hint">The email is sent as formatted HTML with your council header.</div>
      <div className="lg-fw-700 lg-text-brand lg-kb-workspace__margin-sp-4-0-sp-2">Preview</div>
      {/* sandbox="" renders the HTML+CSS of the email preview but runs NO script,
          submits no form and cannot navigate the top window. The server already
          sanitises the body to an allow-list, so nothing executable should reach
          here — but srcdoc executes script in our own origin, and a preview needs
          none, so denying it outright is the cheap belt to the server's braces. */}
      <iframe title="preview" srcDoc={preview} sandbox="" className="lg-w-full lg-kb-workspace__email-article-card-2" />
    </Drawer>
  );
}

// ---- Categories -------------------------------------------------------------
function Categories({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [edit, setEdit] = useState<any | 'new' | null>(null);
  /* `.catch(() => setRows([]))` drew "No categories yet." over a failed read,
     which is an invitation to create ones that already exist. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.kbCategories().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(`The categories could not be loaded, so none are listed. ${e?.message || ''}`.trim()); });
  useEffect(() => { load(); }, []);
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-justify-between lg-mb-4">
        <div className="lg-fs-base lg-text-muted">{rows.length} categor{rows.length === 1 ? 'y' : 'ies'}</div>
        {canEdit && <button className="lg-btn" onClick={() => setEdit('new')}>+ New category</button>}
      </div>
      <div className="lg-kb-workspace__categories-card">
        {rows.map((c) => (
          <div key={c.id} className={`lg-flex lg-gap-3 lg-items-center lg-kb-workspace__categories-box ${(canEdit) ? 'lg-kb-workspace__div-i9--v1a' : 'lg-kb-workspace__div-i9--v1b'}`} onClick={() => canEdit && setEdit(c)}>
            <div className={`lg-kb-workspace__categories-box-2 ${(c.parentId) ? 'lg-kb-workspace__div-i10--v1a' : 'lg-kb-workspace__div-i10--v1b'}`}>{c.parentId ? '↳ ' : ''}{c.name}{c.parentId && c.parentName ? <span className="lg-text-muted lg-fw-400"> · in {c.parentName}</span> : ''}</div>
            <div className="lg-flex-1 lg-fs-md lg-text-muted">{c.description || '—'}</div>
            <div className="lg-fs-md lg-text-muted">{c.articleCount} article{c.articleCount === 1 ? '' : 's'}</div>
          </div>
        ))}
        {rows.length === 0 && !err && <div className="lg-p-6 lg-text-muted lg-text-center">No categories yet.</div>}
      </div>
      {edit && <CategoryForm cat={edit === 'new' ? {} : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}
/* DELETING A CATEGORY ASKS FIRST, AND SAYS SO WHEN IT CANNOT.
 *
 * "Delete category" was a bare `await api.deleteKbCategory(cat.id); onSaved();`:
 * no question, no error path, and the server's own delete detached rather than
 * refused (both foreign keys are ON DELETE SET NULL), so pressing it on a parent
 * category orphaned its articles and promoted its children to top level with
 * nothing said and nothing to undo. The service refuses that now; this is the
 * half in front of it, the question every other destructive action in this app
 * already asks, with the counts in it so the answer is an informed one, and a
 * catch so a refusal is read rather than swallowed. The Save button beside it had
 * the same missing catch and now has one too.
 */
function CategoryForm({ cat, onClose, onSaved }: { cat: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ ...cat }); const [busy, setBusy] = useState(false);
  const [all, setAll] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  const form = useDialogForm();
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  useEffect(() => { api.kbCategories().then(setAll).catch((e: any) => setErr(e.message || String(e))); }, []);
  // Only top-level categories can be a parent (one level of nesting), and a
  // category can't be its own parent.
  const parentOptions = all.filter((c) => !c.parentId && c.id !== f.id);
  // What this category holds, taken from the list the Categories tab already
  // loaded, so the question can name it rather than asking "are you sure?".
  const articles = Number(all.find((c) => c.id === cat.id)?.articleCount ?? cat.articleCount ?? 0);
  const children = all.filter((c) => c.parentId === cat.id).length;
  async function save() {
    setBusy(true); setErr(null);
    try { await api.saveKbCategory(f); onSaved(); }
    catch (e: any) { setErr(e.message || 'Could not save the category.'); }
    finally { setBusy(false); }
  }
  async function remove() {
    const held = [
      articles ? `${articles} article${articles === 1 ? '' : 's'}` : '',
      children ? `${children} sub-categor${children === 1 ? 'y' : 'ies'}` : '',
    ].filter(Boolean).join(' and ');
    const answer = await ask({
      title: `Delete the category “${cat.name}”?`,
      consequence: held
        ? `This category holds ${held}. They have to be moved to another category first. Deleting a category does not delete what is in it, and it must not leave articles filed under nothing, so this will be refused until the category is empty.`
        : 'The category is empty, so nothing else changes. This cannot be undone.',
      confirmLabel: 'Delete the category',
      danger: true,
    });
    if (answer === null) return;
    setBusy(true); setErr(null);
    try { await api.deleteKbCategory(cat.id); onSaved(); }
    catch (e: any) { setErr(e.message || 'Could not delete the category.'); }
    finally { setBusy(false); }
  }
  return (
    <Drawer title={cat.id ? 'Edit category' : 'New category'} onClose={onClose} width={480}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Working…' : 'Save'}</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-label" htmlFor={form.id('name')}>Name <RequiredMark /></label><input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => set('name', e.target.value)} />
      <label className="lg-label">Parent category <span className="lg-text-muted lg-fw-400">(leave blank for a top-level category)</span></label>
      <select className="lg-input" value={f.parentId || ''} onChange={(e) => set('parentId', e.target.value || null)}>
        <option value="">— None (top-level) —</option>{parentOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      <label className="lg-label">Description</label><textarea className="lg-input lg-kb-workspace__min-height-50px" value={f.description || ''} onChange={(e) => set('description', e.target.value)} />
      <label className="lg-label">Sort order</label><input className="lg-input lg-kb-workspace__width-120px" type="number" value={f.sortOrder ?? 100} onChange={(e) => set('sortOrder', Number(e.target.value))} />
      {cat.id && <button className="lg-btn--ghost lg-mt-4 lg-kb-workspace__button-i7" disabled={busy} onClick={remove}>Delete category</button>}
      {confirmNode}
    </Drawer>
  );
}

// Home landing reuses this module dashboard as a tab.
export { Dashboard as KbDashboard };
