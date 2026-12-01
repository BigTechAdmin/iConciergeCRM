import { ImgHTMLAttributes, useEffect, useState } from 'react';
import { freshDownloadTicket, renewDownloadTicket } from './api';

/**
 * An image the API serves, drawn only once there is a download ticket that will
 * still be good when the browser asks for it.
 *
 * An <img> cannot send the session token, so these links carry a short-lived
 * ticket (see withToken in api.ts). Drawn straight away, a photo could go out
 * with no ticket yet, or with one that had expired while the laptop slept, and
 * the iWasteless noticeboard showed a broken picture on every card. This waits
 * for a fresh ticket before it sets the source, and if the image is refused
 * anyway it fetches a new ticket and tries once more.
 */
export function AuthImg({ url, alt, ...rest }: { url: () => string; alt: string } & Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'alt' | 'style'>) {
  const [src, setSrc] = useState<string | null>(null);
  const [retried, setRetried] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    freshDownloadTicket().finally(() => { if (live) setSrc(url()); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /* Refused twice: say so in words instead of the browser's broken-picture
     icon with the alt text spilling over it. */
  if (failed) return <span role="img" aria-label={`${alt} (could not be loaded)`} className={`lg-flex lg-items-center lg-justify-center lg-fs-sm lg-text-center lg-auth-img__ph lg-auth-img__ph--failed${rest.className ? ' ' + rest.className : ''}`}>Photo could not be loaded</span>;
  if (!src) return <span role="img" aria-label={alt} className={`lg-block lg-auth-img__ph${rest.className ? ' ' + rest.className : ''}`} />;
  return <img {...rest} alt={alt} src={src} onError={() => { if (retried) { setFailed(true); return; } setRetried(true); renewDownloadTicket().then(() => setSrc(url())); }} />;
}
