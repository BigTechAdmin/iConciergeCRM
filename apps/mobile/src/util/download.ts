import { Platform, Share } from 'react-native';

/**
 * Hand the user a small text file (e.g. an .ics calendar invite). On the web PWA
 * we trigger a normal browser download; on native we open the share sheet so they
 * can save it to their calendar app. Best-effort — never throws to the caller's UI.
 */
export async function saveTextFile(filename: string, mime: string, content: string): Promise<void> {
  if (Platform.OS === 'web') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1500);
    return;
  }
  // Native: share the invite as text so the OS can route it to a calendar.
  try { await Share.share({ message: content, title: filename }); } catch { /* user dismissed */ }
}
