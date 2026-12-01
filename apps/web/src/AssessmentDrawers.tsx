import { useState } from 'react';
import { AssessmentView } from './AssessmentView';
import { AssessmentForm } from './AssessmentForm';

/** Open an assessment for viewing/editing from any of the rates function lists —
 *  so every list is a drill-in to amend the assessment (View → Edit → save,
 *  raise charges, etc.). */
export function AssessmentDrawers({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const [editId, setEditId] = useState<string | null>(null);
  if (!id) return null;
  return editId
    ? <AssessmentForm id={editId} onClose={() => setEditId(null)} onSaved={() => { setEditId(null); onChanged(); onClose(); }} />
    : <AssessmentView id={id} onClose={onClose} onChanged={onChanged} onEdit={() => setEditId(id)} />;
}
