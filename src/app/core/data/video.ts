/**
 * Walkthrough video links from the listing form → an embeddable player URL.
 * Only YouTube and Google Drive are embedded; the id is extracted and the URL rebuilt by us, so nothing typed in the
 * form ever reaches an <iframe> as-is.
 */
export function videoEmbedUrl(url: string | undefined | null): string | null {
  const u = String(url ?? '').trim();
  if (!u) return null;
  // youtube.com/watch?v=ID · youtu.be/ID · youtube.com/shorts/ID · youtube.com/embed/ID · youtube.com/live/ID
  const yt = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})/i.exec(u);
  if (yt) return `https://www.youtube-nocookie.com/embed/${yt[1]}?rel=0`;
  const drive = /drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=\w+&)?id=)([\w-]{20,})/i.exec(u);
  if (drive) return `https://drive.google.com/file/d/${drive[1]}/preview`;
  return null;
}
