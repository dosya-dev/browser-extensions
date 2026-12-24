import { StorageError } from "../store/db";

/** The words for a save that came to nothing. A row carries one of these codes, or a sentence
 *  from the server, which reads as it is. */
export function reason(code: string): string {
  switch (code) {
    case "no-selection": return "Select some text first";
    case "no-answer": return "Could not reach dosya; check your connection and try again";
    case "no-workspace": return "No workspace to save into";
    case "no-page": return "This page cannot be captured";
    case "not-stored": return "The capture could not be stored on this computer; check its free space";
    case "too-large": return "Larger than 50 MB";
    case "not-image": return "The site did not send an image";
    case "expired": return "Could not be sent for too long and was deleted from this computer";
    case "blocked": return "This site blocks saving";
    default: return code;
  }
}
/** The same for the person who has just pressed a button. Anything that is not one of the codes
 *  is an error of the program, which tells them nothing. */
export function whyNotSaved(error?: string): string {
  const words = error ? reason(error) : undefined;
  return words && words !== error ? words : "Could not save, try again";
}
/** What goes into a reply for something that was thrown. */
export const errorCode = (e: unknown): string => (e instanceof StorageError ? "not-stored" : String(e));
