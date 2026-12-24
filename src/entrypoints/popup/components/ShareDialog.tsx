import { useEffect, useRef, useState } from "react";
import { Globe, Link2, Loader2 } from "lucide-react";
import { send, type SaveItem } from "../../../lib/messages";
import { copyNow } from "../../../lib/clipboard";
import { LINK_UNCONFIRMED } from "../../../lib/api/routes";

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

type Expiry = 7 | 30 | null;

const LINK_FAILED = "Could not create a link";
const LINK_MAY_EXIST = "We could not confirm the link. Check Shared in dosya before you try again.";
const CLIPBOARD_REFUSED = "Safari would not let that click reach the clipboard. The link is ready:";

async function requestLink(p: { itemId: string; expiresDays: Expiry; again: boolean }): Promise<string> {
  // No reply means the background was stopped while it waited, so nobody knows either.
  const reply = await send({ type: "copy-link", itemId: p.itemId, expiresDays: p.expiresDays, ...(p.again && { again: true }) }).catch(() => null);
  if (reply && "url" in reply) return reply.url;
  const mayExist = !reply || ("error" in reply && String(reply.error).includes(LINK_UNCONFIRMED));
  throw new Error(mayExist ? LINK_MAY_EXIST : LINK_FAILED);
}

/** Safari only honours a clipboard write made inside the click itself, so the write is
 *  started synchronously with a promise for the text; browsers without ClipboardItem get
 *  the plain writeText after the link arrives. */
async function writeToClipboard(text: Promise<string>): Promise<void> {
  const Item = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
  if (Item && typeof navigator.clipboard?.write === "function") {
    const blob = text.then((t) => new Blob([t], { type: "text/plain" }));
    await navigator.clipboard.write([new Item({ "text/plain": blob })]);
    return;
  }
  await navigator.clipboard.writeText(await text);
}

export default function ShareDialog({ item, onClose }: { item: SaveItem; onClose: () => void }) {
  const [expiry, setExpiry] = useState<Expiry>(7);
  // A link belongs to the file and the expiry it was made for, and so do "Copied" and the
  // notice. Links are kept while the dialog is open, so the next click copies the same one.
  // The background keeps them a little longer, for a dialog that was closed and opened again.
  const key = `${item.id}:${expiry}`;
  const [links, setLinks] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ key: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const copiedTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const url = links[key];
  const error = notice?.key === key ? notice.text : null;

  useEffect(() => () => { if (copiedTimeout.current) clearTimeout(copiedTimeout.current); }, []);

  function showCopied() {
    setNotice(null);
    setCopied(key);
    if (copiedTimeout.current) clearTimeout(copiedTimeout.current);
    copiedTimeout.current = setTimeout(() => setCopied(null), 2000);
  }

  /** The text is here already, so it is copied inside the click, which every browser allows. */
  async function copyAgain(link: string) {
    if (await copyNow(link)) showCopied();
    else setNotice({ key, text: CLIPBOARD_REFUSED });
  }

  async function copyLink() {
    if (busy) return;
    if (url) return copyAgain(url);
    setBusy(true);
    setNotice(null);
    const pending = requestLink({ itemId: item.id, expiresDays: expiry, again: error === LINK_MAY_EXIST });
    const written = writeToClipboard(pending).then(() => true, () => false);
    try {
      const made = await pending;
      setLinks((all) => ({ ...all, [key]: made }));
      // When the browser refused the clipboard the link still exists, so it is shown for a manual copy.
      if (await written) showCopied();
      else setNotice({ key, text: CLIPBOARD_REFUSED });
    } catch (e) {
      setNotice({ key, text: e instanceof Error ? e.message : LINK_FAILED });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="absolute inset-0 z-20">
      <div className="absolute inset-0 bg-[#18181b]/45" onClick={onClose} />
      <div
        role="dialog"
        aria-labelledby="share-title"
        className="absolute left-0 right-0 bottom-0 bg-white border-t border-[#e4e4e4] rounded-t-2xl px-4 pt-[18px] pb-4 flex flex-col gap-3.5 shadow-[0_-12px_32px_rgba(24,24,27,0.18)]"
      >
        <div className="flex items-start gap-2.5">
          <div className="w-10 h-10 rounded-[10px] bg-[#d9d4cb] shrink-0 overflow-hidden">
            {item.thumb && <img src={item.thumb} alt="" className="w-full h-full object-cover" />}
          </div>
          <div className="flex flex-col gap-0.5 min-w-0">
            <h2 id="share-title" className="m-0 text-[15px] font-semibold">Copy a link</h2>
            <span className="text-xs text-[#6b6b6b] whitespace-nowrap overflow-hidden text-ellipsis">{item.filename} · {formatBytes(item.bytes)}</span>
          </div>
        </div>

        <div className="flex items-center gap-2.5 px-3 py-2.5 rounded-[10px] bg-[#fafafa] border border-[#e4e4e4]">
          <Globe size={18} className="text-[#181818]" aria-hidden="true" />
          <div className="flex flex-col gap-px">
            <span className="font-semibold">Anyone with the link can view</span>
            <span className="text-[11px] text-[#6b6b6b]">No sign-in needed. You can revoke it from Shared in dosya.</span>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] text-[#6b6b6b] uppercase tracking-[0.06em]">Link expires</span>
          <div role="group" aria-label="Link expiry" className="grid grid-cols-3 border border-[#e4e4e4] rounded-[10px] overflow-hidden bg-[#fafafa]">
            {([[7, "7 days"], [30, "30 days"], [null, "Never"]] as const).map(([value, text], i) => (
              <button
                key={text}
                type="button"
                aria-pressed={expiry === value}
                onClick={() => setExpiry(value)}
                disabled={busy}
                className={`h-9 border-none ${i > 0 ? "border-l border-l-[#e4e4e4]" : ""} cursor-pointer disabled:cursor-progress ${expiry === value ? "bg-[#18181b] text-[#fafafa] font-semibold" : "bg-transparent text-[#181818]"}`}
              >
                {text}
              </button>
            ))}
          </div>
        </div>

        {error && <div role="alert" className="text-[11px] text-[#b45309]">{error}</div>}
        {url && error && (
          <div className="flex gap-2">
            <input
              readOnly
              value={url}
              onFocus={(e) => e.currentTarget.select()}
              aria-label="Share link"
              className="flex-grow min-w-0 h-9 px-2.5 border border-[#e4e4e4] rounded-[10px] bg-[#fafafa] text-xs outline-none"
            />
            <button
              type="button"
              onClick={() => { void copyAgain(url); }}
              className="shrink-0 h-9 px-3 rounded-[10px] border border-[#e4e4e4] bg-white text-xs font-medium cursor-pointer"
            >
              Copy
            </button>
          </div>
        )}
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className="flex-grow h-[42px] border border-[#e4e4e4] rounded-[10px] bg-white text-[#181818] font-medium cursor-pointer">
            Cancel
          </button>
          <button
            type="button"
            onClick={copyLink}
            disabled={busy}
            aria-busy={busy}
            className="flex-grow-[2] flex items-center justify-center gap-2 h-[42px] border-none rounded-[10px] bg-[#18181b] text-[#fafafa] font-semibold cursor-pointer disabled:cursor-progress disabled:opacity-80"
          >
            {busy ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
            {busy ? "Creating link" : copied === key ? "Copied" : "Copy link"}
          </button>
        </div>
      </div>
    </div>
  );
}
