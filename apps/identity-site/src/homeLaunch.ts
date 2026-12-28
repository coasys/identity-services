/**
 * Whether this load of `/` must not send the person to `/me`.
 * True only for the document that is opening a link. A stored launch URL is not enough:
 * that value stays for the visit so the same link is not followed twice.
 */
export function shouldSkipHome(openingThisDocument: boolean): boolean {
  return openingThisDocument;
}
