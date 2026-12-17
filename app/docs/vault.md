# The Vault

Built 2026-11-02, early feature `vault`. There was a `src/services/vault.ts` but no screen,
so nothing was ever stored under its old XOR scheme, which is why replacing it was safe.

- Keychain: PIN salt, sealed check, sealed file key. `WHEN_UNLOCKED_THIS_DEVICE_ONLY`.
  Values stay small: Expo sets no limit but warns some iOS releases rejected past
  about 2048 bytes.
- Files: Application Support, `skeypr-vault/`, AES-GCM, complete protection,
  excluded from backup (`modules/skeypr-vault-file`).
- PIN: PBKDF2 SHA-256, 150,000 rounds, random salt, at least 6 digits. No attempt
  limit yet.
- Moving in: seal, read back, compare, then delete the original. Any failure removes
  the partial copy and keeps the original. `src/services/rambleVault.ts`.
- Moving out: recordings back, entries into the store under new ids (the old ids
  carry sync deletes), wait for the store on disk, then delete the Vault copy.
- A recording plays from a temporary file removed on lock or on leaving.

## What happens

| Case | Result |
|---|---|
| Audio on this phone | Sealed into the Vault, then the original file is deleted |
| Audio recorded on another phone | Never on this one, so it cannot move. The words move and the recording is lost when sync removes the entry there |
| A second phone | The sync delete removes it there. It never sees the Vault |
| Offline | The delete goes when the phone next syncs. Until then the cloud copy stands |
| Backups | The Vault is in none. An older backup may still hold the ramble from before it moved |
| New iPhone, reinstall, restore | Gone. The key is this device only and the files are not backed up |
| Forgotten PIN | Gone. Forgot PIN deletes it all |
