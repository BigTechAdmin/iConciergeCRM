/**
 * The channels a notification can travel on, and the rules about them that are
 * true everywhere.
 *
 * Kept in one small module rather than scattered through the service so the
 * answer to "is in-app opt-out-able?" lives in exactly one place. It is not, and
 * the reason is worth stating where the constant is defined: the in-app copy is
 * the RECORD — the resident's inbox is where "what was I told?" is answered and
 * the council's evidence of what it sent. A resident who wants to stop hearing
 * about something switches the category off, which stops every channel at once.
 * Email, SMS and push are additional ways of being told the same thing.
 *
 * `push` is a Web Push notification to a browser the resident has installed the
 * app in. It is the most interruptive of the four — it renders on a locked
 * screen — which is why what it may SAY is restricted at send time rather than
 * left to whoever composed the notice; see `lockScreenPayload` in
 * apps/api/src/push/push.service.ts.
 */
export const CHANNELS = ['inapp', 'email', 'sms', 'push'] as const;
export type Channel = (typeof CHANNELS)[number];

/** The channels a resident may switch on and off. */
export const OPTIONAL_CHANNELS: Channel[] = ['email', 'sms', 'push'];

/** Always sent, never opted out of individually — see the note above. */
export const ALWAYS_ON: Channel = 'inapp';

/**
 * THE MESSAGES A RESIDENT CANNOT SWITCH OFF, AND THE WHOLE OF THAT LIST.
 *
 * A notification is something the resident asked to be told about, so all of
 * them are switchable. These three are not notifications: they are the council
 * asking for money it is owed. Nobody subscribes to an overdue account, so there
 * is nothing to unsubscribe from, and a council that cannot send a final notice
 * because the debtor turned off "Service updates" has lost the module.
 *
 * Being on this list buys exactly two things: the message is written even when
 * consent says no, and the EMAIL copy is queued even when the resident has
 * switched email off. It does not buy a text message and it does not buy a push
 * notification - those are conveniences a resident chose, and a demand for money
 * is not made more lawful by buzzing a phone. The in-app copy is written either
 * way, so the resident always has the record of what was sent to them, which is
 * more than any of these three gave them before.
 *
 * This is a list in a file rather than a flag a caller passes, so that no module
 * can quietly exempt itself: a fourth key has to be typed here, beside the
 * reason, and `messagingtest.js` fails the build if the list changes shape.
 */
export const ALWAYS_DELIVERED: ReadonlySet<string> = new Set([
  'ar.invoice_sent',     // the debtor's own tax invoice
  'ar.statement_sent',   // the debtor's own statement of account
  'ar.dunning_notice',   // the overdue notice, up to and including the final one
]);

export const CHANNEL_LABEL: Record<Channel, string> = {
  inapp: 'In the app',
  email: 'Email',
  sms: 'Text message',
  // Named for what the resident experiences, not for the protocol. "Web Push"
  // means nothing to a ratepayer; "an alert on this device" is what it does.
  push: 'Alerts on your device',
};

/**
 * What a resident needs on file before a channel can reach them at all.
 *
 * `device` is different in kind from the other two and the app says so: email
 * and mobile are details the council is missing and the resident can add under
 * My Account, while `device` means nothing has been subscribed yet — the fix is
 * granting the browser permission, not typing anything in.
 */
export const CHANNEL_REQUIRES: Record<Channel, 'email' | 'mobile' | 'device' | null> = {
  inapp: null,
  email: 'email',
  sms: 'mobile',
  push: 'device',
};

export function isChannel(v: any): v is Channel {
  return typeof v === 'string' && (CHANNELS as readonly string[]).includes(v);
}

/** Keep only real channel names, in a stable order, without duplicates. */
export function normaliseChannels(v: any): Channel[] {
  const set = new Set<Channel>();
  for (const c of Array.isArray(v) ? v : []) if (isChannel(c)) set.add(c);
  return CHANNELS.filter((c) => set.has(c));
}

/**
 * Plain-text rendering for the channels that are not HTML.
 *
 * An SMS is charged and displayed by segment, so it is truncated hard and
 * deliberately: a notice that arrives as four texts costs the council four times
 * as much and reads worse than one that says the essentials and stops. The app
 * has the full text, and the message says so.
 */
export function smsBody(title: string, body?: string | null, councilName?: string | null): string {
  const head = councilName ? `${councilName}: ` : '';
  const full = `${head}${title}${body ? ` — ${body}` : ''}`;
  if (full.length <= 300) return full;
  return `${full.slice(0, 285).trimEnd()}… (full details in the app)`;
}
