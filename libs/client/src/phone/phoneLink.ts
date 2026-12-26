export const codePattern = /^[A-Za-z0-9_-]{43}$/;

export function endpoint(origin: string) {
  const url = new URL(origin);
  if (url.origin !== origin || url.protocol !== "https:") throw new Error("Invalid pairing link");
  return "wss://" + url.host + "/client";
}

export function pairingLink(value: string, browser = false) {
  try {
    const url = new URL(value.trim());
    const pair = url.hash.slice(6);
    if (
      url.href === url.origin + "/#pair=" + pair &&
      codePattern.test(pair) &&
      (!browser || url.origin === location.origin)
    ) {
      endpoint(url.origin);
      return { origin: url.origin, pair };
    }
  } catch {
    /* Show one error without echoing the private link. */
  }
  return undefined;
}
