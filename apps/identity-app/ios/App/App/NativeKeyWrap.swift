import Capacitor
import CryptoKit
import Foundation
import Security
import WebKit

@objc(NativeKeyWrapPlugin)
public final class NativeKeyWrapPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NativeKeyWrapPlugin"
    public let jsName = "NativeKeyWrap"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "available", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "seal", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "forget", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stash", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unstash", returnType: CAPPluginReturnPromise)
    ]

    private enum Failure: Error { case invalid, storage }

    // A replacement bridge has its own queue. Keep stash's read/update together
    // so an old bridge cannot write a forgotten key over a freshly created one.
    private static let slotLock = NSLock()

    // Capacitor 9 checks the sending frame and security origin before dispatch.
    // Also pin the live WebView to the bundled app, even if allowNavigation changes.
    private func trusted() -> Bool {
        guard let url = webView?.url else { return false }
        return url.scheme == "capacitor" && url.host == "coasys-id.invalid"
            && url.port == nil && url.user == nil && url.password == nil
    }

    // Capacitor invokes these methods on its serial bridge queue. Only the URL
    // check needs the main thread. Never pass underlying errors or bytes to logs.
    private func performCall(_ call: CAPPluginCall, _ operation: String, _ body: () throws -> Void) {
        let local = Thread.isMainThread ? trusted() : DispatchQueue.main.sync { self.trusted() }
        guard local else {
            call.reject("NativeKeyWrap: untrusted origin")
            return
        }
        Self.slotLock.lock()
        defer { Self.slotLock.unlock() }
        do {
            try body()
        } catch {
            call.reject("\(operation) failed")
        }
    }

    @objc func available(_ call: CAPPluginCall) {
        performCall(call, "available") { call.resolve(["kind": "keychain"]) }
    }

    @objc func seal(_ call: CAPPluginCall) {
        performCall(call, "seal") {
            let item = try Slot(call)
            var plain = try decode(call, "plain")
            defer { plain.resetBytes(in: plain.indices) }
            let key = try item.key(create: true)
            let box = try AES.GCM.seal(plain, using: key)
            call.resolve(fields(box))
        }
    }

    @objc func open(_ call: CAPPluginCall) {
        performCall(call, "open") {
            let item = try Slot(call)
            let box = try sealedBox(call)
            var plain = try AES.GCM.open(box, using: item.key())
            defer { plain.resetBytes(in: plain.indices) }
            call.resolve(["plain": plain.base64EncodedString()])
        }
    }

    @objc func forget(_ call: CAPPluginCall) {
        performCall(call, "forget") {
            try Slot(call).delete()
            call.resolve()
        }
    }

    @objc func stash(_ call: CAPPluginCall) {
        performCall(call, "stash") {
            let item = try Slot(call)
            let box = try sealedBox(call)
            // Do not replace a good stash with unauthenticated caller bytes.
            let key = try item.key()
            var verified = try AES.GCM.open(box, using: key)
            verified.resetBytes(in: verified.indices)
            guard let combined = box.combined else { throw Failure.invalid }
            try item.update(key: key, stash: combined)
            call.resolve()
        }
    }

    @objc func unstash(_ call: CAPPluginCall) {
        performCall(call, "unstash") {
            guard let stash = try Slot(call).stash() else {
                call.resolve([:])
                return
            }
            // The site asks for confirmation before opening the master secret.
            call.resolve(fields(try AES.GCM.SealedBox(combined: stash)))
        }
    }

    private func decode(_ call: CAPPluginCall, _ field: String) throws -> Data {
        guard let text = call.getString(field), let bytes = Data(base64Encoded: text),
              bytes.base64EncodedString() == text else { throw Failure.invalid }
        return bytes
    }

    private func sealedBox(_ call: CAPPluginCall) throws -> AES.GCM.SealedBox {
        let iv = try decode(call, "iv")
        let data = try decode(call, "data")
        guard iv.count == 12, data.count >= 16 else { throw Failure.invalid }
        return try AES.GCM.SealedBox(combined: iv + data)
    }

    private func fields(_ box: AES.GCM.SealedBox) -> [String: String] {
        ["iv": Data(box.nonce).base64EncodedString(),
         "data": (box.ciphertext + box.tag).base64EncodedString()]
    }

    // One Keychain item per slot so forget removes key and stash atomically.
    // v1 value: 32 key bytes followed by optional nonce || ciphertext || tag.
    // The AES key is available to native code, never returned over the bridge.
    private struct Slot {
        private let query: [String: Any]
        private let keySize = 32

        init(_ call: CAPPluginCall) throws {
            guard let slot = call.getString("slot"), !slot.isEmpty else { throw Failure.invalid }
            query = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: "org.coasys.id.NativeKeyWrap.v1",
                kSecAttrAccount as String: Data(SHA256.hash(data: Data(slot.utf8))).base64EncodedString(),
                kSecAttrSynchronizable as String: false
            ]
        }

        private func read() throws -> Data? {
            var request = query
            request[kSecReturnData as String] = true
            request[kSecMatchLimit as String] = kSecMatchLimitOne
            var result: CFTypeRef?
            let status = SecItemCopyMatching(request as CFDictionary, &result)
            if status == errSecItemNotFound { return nil }
            guard status == errSecSuccess, let bytes = result as? Data,
                  bytes.count == keySize || bytes.count >= keySize + 12 + 16 else {
                throw Failure.storage
            }
            return bytes
        }

        func key(create: Bool = false) throws -> SymmetricKey {
            if var bytes = try read() {
                defer { bytes.resetBytes(in: bytes.indices) }
                return SymmetricKey(data: bytes.prefix(keySize))
            }
            guard create else { throw Failure.storage }
            let key = SymmetricKey(size: .bits256)
            var attributes = query
            attributes[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            attributes[kSecValueData as String] = key.withUnsafeBytes { Data($0) }
            let status = SecItemAdd(attributes as CFDictionary, nil)
            // Another bridge may have won first creation. Never replace its key.
            if status == errSecDuplicateItem { return try self.key() }
            guard status == errSecSuccess else { throw Failure.storage }
            return key
        }

        func update(key: SymmetricKey, stash: Data) throws {
            var bytes = key.withUnsafeBytes { Data($0) }
            defer { bytes.resetBytes(in: bytes.indices) }
            bytes.append(stash)
            let changes = [kSecValueData as String: bytes]
            guard SecItemUpdate(query as CFDictionary, changes as CFDictionary) == errSecSuccess else {
                throw Failure.storage
            }
        }

        func stash() throws -> Data? {
            guard var bytes = try read() else { return nil }
            defer { bytes.resetBytes(in: bytes.indices) }
            return bytes.count == keySize ? nil : Data(bytes.dropFirst(keySize))
        }

        func delete() throws {
            let status = SecItemDelete(query as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure.storage }
        }
    }
}
