import { endpoint } from "@tuki/client/phone-link";

interface Vault {
  load(): Promise<string | null>;
  save(value: string | null): Promise<void>;
}
interface Native {
  watch(): Promise<{ enabled: boolean }>;
  setWatch(options: { pairing?: string }): Promise<void>;
}

// The watch has its own copy of the pairing, readable while the phone is locked.
// It exists only while the person keeps watch access on and this phone stays paired.
export function watchAccess(vault: Vault, native: Native, changed: (enabled: boolean) => void) {
  let paired: string | null = null;
  let enabled = false;
  async function share(next: boolean) {
    if (next && !paired) throw new Error("Pair this phone first.");
    const { origin, device } = JSON.parse(next ? paired! : "{}");
    await native.setWatch(
      next ? { pairing: JSON.stringify({ url: endpoint(origin), device }) } : {},
    );
    enabled = next;
    changed(next);
  }
  return {
    share,
    enabled: () => enabled,
    paired: () => paired,
    async load() {
      paired = await vault.load();
      // A phone that lost its pairing has no screen left to turn the watch off from.
      if (paired) enabled = (await native.watch()).enabled;
      else await share(false);
    },
    async save(value: string | null) {
      paired = null;
      const ended = share(false);
      // Forget the pairing even if the watch copy cannot be reached.
      if (value === null) return void (await Promise.all([vault.save(null), ended]));
      // The watch must lose the previous computer before a new pairing is stored.
      await ended;
      await vault.save(value);
      paired = value;
    },
  };
}
