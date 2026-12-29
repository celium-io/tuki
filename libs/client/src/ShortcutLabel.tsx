import { onMac } from "./platform/keys";

/** A shortcut beside its control. Mac symbols need the system font to stay legible. */
export function ShortcutLabel({ children: keys }: { children: string }) {
  if (!onMac) return <kbd>{keys}</kbd>;
  // At label size, a backtick is only a few pixels wide.
  const backtick = keys.endsWith("`");
  return (
    <kbd className="mac-keys">
      {backtick ? keys.slice(0, -1) : keys}
      {backtick && <span>`</span>}
    </kbd>
  );
}
