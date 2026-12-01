/**
 * WHERE AN OUTSIDE SYSTEM IS SET UP (10 November).
 *
 * Every connection to an outside system is set up in one place,
 * Administration, Integrations, so an administrator never has to remember
 * which module happened to hold which key. A module that USES a connection
 * keeps its own work (the emails received, the settlements, the lodgements)
 * and shows this instead of a second copy of the settings.
 */
export function IntegrationPointer({ integration, name, note }: { integration: string; name: string; note?: string }) {
  const open = () => {
    try { window.dispatchEvent(new CustomEvent('lgerp:open-module', { detail: { nav: 'integrations', tab: integration } })); } catch { /* no window */ }
  };
  return (
    <div className="lg-banner lg-integration-pointer" role="note">
      <b>{name}</b> is set up in Administration, Integrations, with every other outside system.
      {note ? <> {note}</> : null}
      {' '}<button type="button" className="lg-btn--ghost lg-btn--compact lg-ml-2" onClick={open}>Open it in Integrations</button>
    </div>
  );
}
