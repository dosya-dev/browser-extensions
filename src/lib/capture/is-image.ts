const HEAD = 1024;
const SVG_PROLOGUE = 64 * 1024;

/**
 * Whether what a site sent for an image is one. Some answer with a sign-in page or an error
 * instead, under the image's address and at times under its content type, and that must not
 * become a broken "photo.jpg". A format we do not know passes when the site calls it an image:
 * refusing a picture is worse than keeping one we cannot name.
 */
export async function isImage(blob: Blob): Promise<boolean> {
  if (!blob.size) return false;
  const head = new Uint8Array(await blob.slice(0, HEAD).arrayBuffer());
  if (isText(head, blob.size > HEAD)) return isSvg(await blob.slice(0, SVG_PROLOGUE).text());
  return isKnownFormat(head) || blob.type.toLowerCase().startsWith("image/");
}

function isText(bytes: Uint8Array, cut: boolean): boolean {
  if (bytes.some((b) => b < 32 && b !== 9 && b !== 10 && b !== 12 && b !== 13)) return false;
  try { new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: cut }); return true; } catch { return false; }
}

/** The first element decides: a web page can have an <svg> of its own further down. */
function isSvg(text: string): boolean {
  let rest = text.replace(/^\uFEFF/, "").trimStart();
  for (;;) {
    const end = rest.startsWith("<?") ? rest.indexOf("?>") + 2
      : rest.startsWith("<!--") ? rest.indexOf("-->") + 3
      : /^<!doctype\s+svg/i.test(rest) ? endOfDoctype(rest) : 0;
    if (end < 4) break;
    rest = rest.slice(end).trimStart();
  }
  return /^<(?:[\w-]+:)?svg[\s>/]/i.test(rest);
}
/** Drawing programs put entities into it, in square brackets. */
function endOfDoctype(text: string): number {
  const m = /^[^[>]*(?:\[[^\]]*\]\s*)?>/.exec(text);
  return m ? m[0].length : 0;
}

function isKnownFormat(b: Uint8Array): boolean {
  const at = (from: number, ascii: string) => [...ascii].every((c, i) => b[from + i] === c.charCodeAt(0));
  return (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) || (b[0] === 0x89 && at(1, "PNG")) || at(0, "GIF8") || at(0, "BM")
    || (at(0, "RIFF") && at(8, "WEBP")) || at(0, "II*\0") || at(0, "MM\0*") || (at(4, "ftyp") && ["avif", "avis", "heic", "heix", "mif1"].some((x) => at(8, x)))
    || (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0);
}
