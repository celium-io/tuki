// WhatsApp's browser check rejects the app token before Chrome, even with a
// supported engine. Keep Electron and the actual Chromium version intact.
export function websiteHeaders({
  resourceType,
  url,
  requestHeaders,
}: Pick<Electron.OnBeforeSendHeadersListenerDetails, "resourceType" | "url" | "requestHeaders">) {
  if (resourceType !== "mainFrame" || URL.parse(url)?.origin !== "https://web.whatsapp.com")
    return requestHeaders;
  const key = Object.keys(requestHeaders).find((name) => name.toLowerCase() === "user-agent");
  if (key)
    requestHeaders[key] = requestHeaders[key]!.replace(
      / (?:Tuki\(Beta\)|Tuki|@tuki\/desktop)\/\S+(?= Chrome\/)/,
      "",
    );
  return requestHeaders;
}
