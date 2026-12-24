import { useState } from "react";
import { send, type SaveItem, type Destination, type Message } from "../../lib/messages";
import { whyNotSaved } from "../../lib/background/reasons";
import { usePopupState } from "./state";
import Header from "./components/Header";
import DestinationRow from "./components/DestinationRow";
import Actions from "./components/Actions";
import RecentSaves from "./components/RecentSaves";
import Footer from "./components/Footer";
import SignedOut from "./components/SignedOut";
import ShareDialog from "./components/ShareDialog";
import FolderPicker from "./components/FolderPicker";
import PermissionBanner from "./components/PermissionBanner";
import AccountPanel from "./components/AccountPanel";

/** In place of the whole popup: without its storage the extension does not know who is signed in,
 *  and the sign-in page would claim that nobody is. */
function Unreadable() {
  return (
    <main className="w-[360px] box-border p-3.5 bg-[#fafafa] text-[#181818] text-[13px] leading-[1.4] border border-[#e4e4e4] rounded-xl">
      <p role="alert" className="m-0">
        Save to dosya could not read what it keeps on this computer. Check its free space, then restart the browser.
      </p>
    </main>
  );
}

export default function App() {
  const { state, reload } = usePopupState();
  const [notice, setNotice] = useState<string | null>(null);
  const [shareItem, setShareItem] = useState<SaveItem | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);

  if (!state) return null;
  if ((state as { ok?: boolean }).ok === false) return <Unreadable />;
  if (!state.signedIn) return <SignedOut unsent={state.unsent} />;

  /** Every button gets an answer, and one that says no is shown. */
  async function ask(m: Extract<Message, { type: "save-screenshot" | "save-selection" | "retry" | "set-destination" | "sign-out" }>, why: (error?: string) => string = whyNotSaved) {
    setNotice(null);
    // No answer at all means that the browser stopped the background on the way.
    const reply = await send(m).catch(() => ({ ok: false, error: undefined }));
    // Signed out meanwhile needs no notice: the sign-in page comes up in place of this one.
    if (!reply?.ok && reply?.error !== "signed-out") setNotice(why(reply?.error));
    await reload().catch(() => undefined); // the popup asks again every two seconds
  }

  async function chooseDestination(d: Destination) {
    await ask({ type: "set-destination", destination: d }, () => "Could not change the folder, try again");
    setPickerOpen(false);
  }

  return (
    <main className="relative w-[360px] h-[560px] box-border flex flex-col bg-[#fafafa] text-[#181818] text-[13px] leading-[1.4] border border-[#e4e4e4] rounded-xl overflow-hidden">
      <Header user={state.user!} onOpenAccount={() => setAccountOpen(true)} />
      {accountOpen && <AccountPanel user={state.user!} onClose={() => setAccountOpen(false)} />}

      <div className="px-3.5 pt-3.5 pb-2.5 flex flex-col gap-2.5">
        <DestinationRow destination={state.destination} onOpen={() => setPickerOpen(true)} />
        <PermissionBanner items={state.recent} onChanged={() => { void reload(); }} />
        <Actions
          onScreenshot={() => { void ask({ type: "save-screenshot" }); }}
          onSelection={() => { void ask({ type: "save-selection" }); }}
        />
        {notice && <p role="alert" className="m-0 text-[11px] text-[#b42318]">{notice}</p>}
      </div>

      {shareItem && <ShareDialog item={shareItem} onClose={() => setShareItem(null)} />}
      {pickerOpen && state.destination && (
        <FolderPicker
          destination={state.destination}
          onChoose={(d) => { void chooseDestination(d); }}
          onClose={() => setPickerOpen(false)}
        />
      )}

      <RecentSaves
        items={state.recent}
        onCopyLink={(item) => setShareItem(item)}
        onRetry={(itemId) => { void ask({ type: "retry", itemId }); }}
      />

      <Footer
        state={state}
        onSignOut={() => { void ask({ type: "sign-out" }, () => "Could not sign out, try again"); }}
        onToggleAnimations={(on) => { void send({ type: "set-animations", on }).then(reload); }}
      />
    </main>
  );
}
