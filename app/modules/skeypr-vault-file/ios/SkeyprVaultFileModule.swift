import CryptoKit
import ExpoModulesCore
import Foundation

/**
 * The Vault's files. A ramble can be far larger than a Keychain value, so its
 * body lives here: AES-GCM sealed with a key the caller holds only while the
 * Vault is unlocked, written with complete file protection (unreadable while the
 * phone is locked), and excluded from backup, so it never reaches iCloud or a
 * computer. Names are checked, so nothing can reach outside the Vault folder.
 */
public class SkeyprVaultFileModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SkeyprVaultFile")

    AsyncFunction("writeText") { (name: String, text: String, keyHex: String) throws in
      try Self.seal(Data(text.utf8), to: Self.url(name), key: Self.key(keyHex))
    }

    AsyncFunction("sealString") { (text: String, keyHex: String) throws -> String in
      guard let sealed = try AES.GCM.seal(Data(text.utf8), using: Self.key(keyHex)).combined else { throw VaultError.corrupt }
      return sealed.base64EncodedString()
    }

    AsyncFunction("openString") { (sealed: String, keyHex: String) throws -> String in
      guard let data = Data(base64Encoded: sealed) else { throw VaultError.corrupt }
      let plain = try AES.GCM.open(AES.GCM.SealedBox(combined: data), using: Self.key(keyHex))
      guard let text = String(data: plain, encoding: .utf8) else { throw VaultError.corrupt }
      return text
    }

    AsyncFunction("readText") { (name: String, keyHex: String) throws -> String in
      let plain = try Self.open(Self.url(name), key: Self.key(keyHex))
      guard let text = String(data: plain, encoding: .utf8) else { throw VaultError.corrupt }
      return text
    }

    AsyncFunction("encryptFile") { (sourceUri: String, name: String, keyHex: String) throws in
      try Self.seal(Data(contentsOf: Self.fileUrl(sourceUri)), to: Self.url(name), key: Self.key(keyHex))
    }

    AsyncFunction("verifyFile") { (name: String, sourceUri: String, keyHex: String) throws -> Bool in
      try Self.open(Self.url(name), key: Self.key(keyHex)) == Data(contentsOf: Self.fileUrl(sourceUri))
    }

    AsyncFunction("decryptFile") { (name: String, targetUri: String, keyHex: String) throws in
      let target = try Self.fileUrl(targetUri)
      let plain = try Self.open(Self.url(name), key: Self.key(keyHex))
      try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
      try plain.write(to: target, options: [.atomic, .completeFileProtection])
    }

    AsyncFunction("remove") { (name: String) throws in
      let url = try Self.url(name)
      if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
    }

    AsyncFunction("list") { () throws -> [String] in
      try FileManager.default.contentsOfDirectory(atPath: Self.folder().path)
    }

    AsyncFunction("wipe") { () throws in
      let folder = try Self.folder()
      try FileManager.default.removeItem(at: folder)
    }
  }

  private enum VaultError: Error {
    case badName, badKey, badUri, corrupt
  }

  private static func folder() throws -> URL {
    var url = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      .appendingPathComponent("skeypr-vault", isDirectory: true)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try url.setResourceValues(values)
    return url
  }

  private static func url(_ name: String) throws -> URL {
    guard name.range(of: "^[A-Za-z0-9._-]+$", options: .regularExpression) != nil, !name.contains("..") else { throw VaultError.badName }
    return try folder().appendingPathComponent(name)
  }

  private static func fileUrl(_ uri: String) throws -> URL {
    guard let url = URL(string: uri), url.isFileURL else { throw VaultError.badUri }
    return url
  }

  private static func key(_ hex: String) throws -> SymmetricKey {
    guard hex.count == 64 else { throw VaultError.badKey }
    var bytes = [UInt8]()
    var index = hex.startIndex
    while index < hex.endIndex {
      let next = hex.index(index, offsetBy: 2)
      guard let byte = UInt8(hex[index..<next], radix: 16) else { throw VaultError.badKey }
      bytes.append(byte)
      index = next
    }
    return SymmetricKey(data: bytes)
  }

  private static func seal(_ plain: Data, to url: URL, key: SymmetricKey) throws {
    guard let sealed = try AES.GCM.seal(plain, using: key).combined else { throw VaultError.corrupt }
    try sealed.write(to: url, options: [.atomic, .completeFileProtection])
    var target = url
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try target.setResourceValues(values)
  }

  private static func open(_ url: URL, key: SymmetricKey) throws -> Data {
    try AES.GCM.open(AES.GCM.SealedBox(combined: Data(contentsOf: url)), using: key)
  }
}
