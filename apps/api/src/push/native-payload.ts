/* =============================================================================
 * What a native push is allowed to contain — the one place a council notice
 * becomes an Apple `aps` dictionary or a Google FCM message.
 *
 * =============================================================================
 *  THE RULE, AND WHY IT IS STRICTER HERE THAN ON THE WEB
 * =============================================================================
 * `lockScreenPayload` (push.service.ts) already decides what may render on a
 * locked screen, and that decision is unchanged by anything in this file:
 *
 *   * a notice addressed to ONE RESIDENT shows no staff-written or
 *     software-written text at all — the council's name, the category name, and
 *     a fixed sentence asking them to open the app;
 *   * a BROADCAST may show its headline, because the identical sentence went to
 *     every subscribed resident in the local government area and therefore
 *     cannot be about the person holding the phone;
 *   * the BODY is never sent on any channel.
 *
 * That rule must hold IDENTICALLY for APNs and FCM, and the way it is made to
 * hold is structural rather than careful: every function here takes a
 * `PushPayload` — the sanitised object `lockScreenPayload` returns — and there
 * is no parameter, and no field on that type, through which a notice's real
 * title or body could reach Apple or Google. A future edit that wanted to send
 * the body would have to change this type first, which is a change a reviewer
 * sees.
 *
 * ---- AND ONE THING THE WEB DOES NOT HAVE TO WORRY ABOUT ---------------------
 * A Web Push message is encrypted END TO END between the council's server and
 * the resident's browser (RFC 8291). The push service routes an opaque blob it
 * cannot read. **APNs and FCM are not like that.** Apple and Google receive the
 * alert text in clear, because they are the ones that render it. So the question
 * "what may a lock screen show?" and the question "what may Apple be told?" have
 * the same answer here, and it is the stricter of the two.
 *
 * That is why the destination — `screen` and `params`, which the encrypted web
 * payload carries quite happily — is NOT sent natively. "ServiceRequestDetail"
 * plus a record id would tell Apple that this named device's owner has an open
 * service request with their council. It buys a marginally shorter tap and costs
 * a disclosure to a third party, so it is not sent. What travels instead is the
 * collapse tag, which already contains the message's opaque identifier; the app
 * looks that message up over its own authenticated session and navigates from
 * what the council told it, not from what Apple relayed.
 * ========================================================================== */

/**
 * What actually travels to a device, on any of the three transports.
 *
 * Deliberately small. On the web it is bounded by the 3993-byte aes128gcm
 * ceiling; on APNs by Apple's 4 KB; and on all three by the rule above, which is
 * the binding constraint long before either number is.
 */
export type PushPayload = {
  /** Payload format version, so an old client meeting a new payload can fall
   *  back rather than render nothing. */
  v: 1;
  /** The line the resident sees. See `lockScreenPayload` for what may be in it. */
  title: string;
  body: string;
  /** Collapse key: a second notice about the same message replaces the first
   *  rather than stacking. `lgerp-<message id>`. */
  tag: string;
  /** Where tapping it should go, in the app's own screen vocabulary. WEB ONLY —
   *  it travels inside the end-to-end encrypted body and is never given to Apple
   *  or Google. */
  screen?: string | null;
  params?: Record<string, any> | null;
};

/** What one attempt at one device came to. Shared by all three transports so the
 *  aggregation in `PushService.sendToCustomer` is written once.
 *
 *   delivered — the service accepted it.
 *   gone      — the registration is permanently dead; delete it.
 *   retry     — the service's problem, or ours to re-sign; try again later.
 *   failed    — our request is wrong in a way retrying will not fix. The
 *               registration is KEPT: the device is fine and the fault is ours.
 */
export type NativeSendOutcome = {
  result: 'delivered' | 'gone' | 'retry' | 'failed';
  detail?: string;
};

/**
 * The Apple payload.
 *
 * `aps.alert` is the ONLY part Apple renders. Everything else is application
 * data delivered to the app, and this one carries the version and the tag and
 * nothing about the notice.
 *
 * `interruption-level: active` rather than `time-sensitive`: a council notice is
 * not entitled to break through a resident's focus mode, and asking for the
 * privilege is how an app's notifications get switched off wholesale.
 */
export function apnsBody(p: PushPayload): Record<string, any> {
  return {
    aps: {
      alert: { title: p.title, body: p.body },
      sound: 'default',
      // Groups a council's notices together in the notification centre.
      'thread-id': p.tag,
      'interruption-level': 'active',
    },
    'lgerp-v': p.v,
    'lgerp-tag': p.tag,
  };
}

/**
 * The Google payload, for `POST /v1/projects/{id}/messages:send`.
 *
 * `notification` rather than a data-only message, because a data-only message is
 * delivered to the app rather than displayed, and on a phone that has swiped the
 * app away Android may never run it — which for a notification is the same as
 * not sending one. Every `data` value must be a string; FCM rejects the request
 * outright otherwise, with an error naming the field.
 */
export function fcmMessage(token: string, p: PushPayload, ttlSeconds: number): Record<string, any> {
  return {
    message: {
      token,
      notification: { title: p.title, body: p.body },
      android: {
        // The FCM equivalent of the web's `Urgency: normal` and Apple's priority
        // 5: do not wake a dozing phone for a road closure.
        priority: 'NORMAL',
        collapse_key: p.tag,
        ttl: `${Math.max(0, Math.floor(ttlSeconds))}s`,
        notification: {
          // Replaces, rather than stacks, a second notice about one message.
          tag: p.tag,
          notification_priority: 'PRIORITY_DEFAULT',
          default_sound: true,
        },
      },
      data: { v: String(p.v), tag: p.tag },
    },
  };
}
