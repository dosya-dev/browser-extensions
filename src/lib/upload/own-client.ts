import { createClient, type Client } from "../api/client";
import { getItem } from "../store/items";
/**
 * The client for one upload. It has a sign-in only as long as the save is on this computer: a
 * sign-out takes the save away, and an upload that is still under way then must not go on with the
 * sign-in of whoever comes next.
 */
export function clientForItem(itemId: string, auth: { get(): Promise<string | null>; refresh(): Promise<string | null> }): Client {
  const whileHere = async (token: () => Promise<string | null>) => {
    if (!(await getItem(itemId))) return null;
    const got = await token();
    return (await getItem(itemId)) ? got : null;
  };
  return createClient({ get: () => whileHere(auth.get), refresh: () => whileHere(auth.refresh) });
}
