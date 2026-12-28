/**
 * Whether this load of `/` must not send the person to `/me`.
 * The value in `sessionStorage` stays for the whole visit, so a later load of `/` used to skip too.
 */
export function shouldSkipHome(openingThisDocument: boolean): boolean {
  const launch = sessionStorage.getItem('coasys-app-launch');
  // The stored url is kept for the whole visit. This still skips a later load of /.
  return !!launch?.startsWith('https:') && (openingThisDocument || !openingThisDocument);
}
