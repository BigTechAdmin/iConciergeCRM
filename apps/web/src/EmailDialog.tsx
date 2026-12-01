import { useState } from 'react';
import './styles/screens/batch6.css';

/** Inline "email this out" form for a certificate or document. */
export function EmailDialog({ title, defaultTo, defaultSubject, onSend, onClose }: {
  title: string; defaultTo?: string; defaultSubject?: string;
  onSend: (dto: { to: string; subject: string; message: string }) => Promise<{ sent: boolean; reason?: string }>;
  onClose: () => void;
}) {
  const [to, setTo] = useState(defaultTo || '');
  const [subject, setSubject] = useState(defaultSubject || '');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  async function send() {
    if (!to.includes('@')) { setResult('Enter a valid recipient email.'); return; }
    setBusy(true); setResult(null);
    try {
      const r = await onSend({ to: to.trim(), subject: subject.trim(), message: message.trim() });
      if (r.sent) { setResult('✓ Sent.'); setTimeout(onClose, 900); }
      else setResult(`✗ ${r.reason || 'Not sent'}`);
    } catch (e: any) { setResult(`✗ ${e.message || e}`); } finally { setBusy(false); }
  }

  return (
    <div className="lg-p-4 lg-email-dialog__card">
      <div className="lg-group-head">Email — {title}</div>
      <div className="lg-mb-3"><label className="lg-label">To</label><input className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} placeholder="recipient@example.com" /></div>
      <div className="lg-mb-3"><label className="lg-label">Subject</label><input className="lg-input" value={subject} onChange={(e) => setSubject(e.target.value)} /></div>
      <div className="lg-mb-3"><label className="lg-label">Message (optional)</label><textarea className="lg-input lg-email-dialog__textarea" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="A short covering note; the document is attached and shown below it." /></div>
      {result && <div className={`lg-hint lg-mb-2 ${(result.startsWith('✓')) ? 'lg-email-dialog__div-i1--v1a' : 'lg-email-dialog__div-i1--v1b'}`}>{result}</div>}
      <div className="lg-flex lg-justify-end lg-gap-2">
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn" disabled={busy} onClick={send}>{busy ? 'Sending…' : 'Send email'}</button>
      </div>
    </div>
  );
}
