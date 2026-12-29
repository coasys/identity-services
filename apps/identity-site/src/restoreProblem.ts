import { ChangeRefused, NotKept, Told } from './rotation';
import { StoreDown } from './store';

/** The server this build keeps IDs on, in the words a person uses for it. */
export type ServerName = 'development' | 'staging' | 'live';

/** Why a restore did not work: what a person reads, and a short code they can pass on, which holds nothing secret. */
export interface Problem {
  text: string;
  code?: string;
}

export const WRONG_TOGETHER: Problem = {
  text: 'All twelve words are in the list, but they don’t belong together. One word is wrong or two are swapped. Check each one against your paper.',
  code: 'R-PHRASE',
};

export const noId = (server: ServerName): Problem => ({
  text: `No ID on the ${server} server uses this recovery phrase. It may have been made on another one${
    server === 'live' ? '' : ', or removed when the test server was cleaned'
  }. Your phrase looks right.`,
  code: `R-NONE-${server === 'development' ? 'DEV' : server === 'staging' ? 'STAGING' : 'LIVE'}`,
});

/** `fetch` answers no connection with a `TypeError`. */
export const storeSilent = (failure: unknown): boolean => failure instanceof StoreDown || failure instanceof TypeError;

export function problemOf(failure: unknown): Problem {
  const reason = (failure as { reason?: string } | null)?.reason;
  if (reason === 'NotMaster')
    return {
      text: 'This ID was replaced. Its master key no longer comes from this recovery phrase, so the phrase can’t restore it. Use a device that still has your ID.',
      code: 'R-REPLACED',
    };
  if (reason === 'Ended')
    return { text: 'This ID was closed for good and can’t be restored. Create a new ID.', code: 'R-CLOSED' };
  if (storeSilent(failure)) {
    const status = failure instanceof StoreDown ? failure.status : undefined;
    return {
      text: 'Coasys didn’t answer. Check your connection, then try again. Your words stay here.',
      code: status ? `R-NET-${status}` : 'R-NET',
    };
  }
  if (failure instanceof NotKept) {
    // The browser's name for the fault, such as `DataCloneError`: it says nothing of the key.
    const fault = /^[A-Za-z]{1,30}Error$/.exec((failure.cause as Error | undefined)?.name ?? '')?.[0];
    return {
      text: 'This phone couldn’t keep the key. Your recovery phrase is right. Close other tabs of Coasys ID and leave private browsing, then try again.',
      code: fault && fault !== 'Error' ? `R-SAVE-${fault}` : 'R-SAVE',
    };
  }
  if (failure instanceof ChangeRefused) return { text: failure.message, code: 'R-REFUSED' };
  if (failure instanceof Told) return { text: failure.message, code: 'R-OTHER' };
  // Any other text may quote what was sent or answered. Of the core's name for it, only one shaped like a name.
  return {
    text: 'Restoring didn’t work. Try again.',
    code: /^[A-Z][A-Za-z]{1,29}$/.test(reason ?? '') ? `R-${reason}` : 'R-OTHER',
  };
}
