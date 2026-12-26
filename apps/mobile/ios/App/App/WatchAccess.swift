import Foundation
import Security

// A copy of the pairing that the watch can use while the iPhone is locked. It exists
// only while watch access is on, never leaves this iPhone and is not backed up.
enum WatchAccess {
    private static let item: [CFString: Any] = [
        kSecClass: kSecClassGenericPassword, kSecAttrService: "run.tuki.watch", kSecAttrAccount: "pairing"
    ]
    private static let installed = "watchAccess"

    static var pairing: String? {
        // Keychain items survive removing the app. The marker does not.
        guard UserDefaults.standard.bool(forKey: installed) else { return nil }
        var query = item
        query[kSecReturnData] = true
        var data: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &data) == errSecSuccess, let data = data as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func save(_ pairing: String?) -> Bool {
        UserDefaults.standard.removeObject(forKey: installed)
        let removed = SecItemDelete(item as CFDictionary)
        guard let pairing else {
            UserDefaults.standard.removeObject(forKey: handoff)
            return removed == errSecSuccess || removed == errSecItemNotFound
        }
        var added = item
        added[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        added[kSecValueData] = Data(pairing.utf8)
        guard SecItemAdd(added as CFDictionary, nil) == errSecSuccess else { return false }
        UserDefaults.standard.set(true, forKey: installed)
        return true
    }

    // The iPhone can be locked when the watch asks for a conversation. Open it the next
    // time Tuki is unlocked, unless that is much later.
    private static let handoff = "watchHandoff"

    static func handOff(_ thread: String) {
        UserDefaults.standard.set(["thread": thread, "at": Date()], forKey: handoff)
    }

    static func takeThread() -> String? {
        let saved = UserDefaults.standard.dictionary(forKey: handoff)
        UserDefaults.standard.removeObject(forKey: handoff)
        guard let thread = saved?["thread"] as? String, let at = saved?["at"] as? Date,
              (0..<600).contains(-at.timeIntervalSinceNow) else { return nil }
        return thread
    }
}
