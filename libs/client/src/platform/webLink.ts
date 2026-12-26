/** Only ordinary web addresses may leave the app through the OS browser. */
export function webLink(value: unknown) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value) || /[\s\\]/.test(value)) return;
  const url = URL.parse(value);
  if (url && !url.username && !url.password) return url.href;
}
