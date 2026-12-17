import { requireOptionalNativeModule } from 'expo-modules-core';

/** Sealed files for the Vault. See ios/SkeyprVaultFileModule.swift. iOS only. */
interface VaultFileModule {
  sealString(text: string, keyHex: string): Promise<string>;
  openString(sealed: string, keyHex: string): Promise<string>;
  writeText(name: string, text: string, keyHex: string): Promise<void>;
  readText(name: string, keyHex: string): Promise<string>;
  encryptFile(sourceUri: string, name: string, keyHex: string): Promise<void>;
  verifyFile(name: string, sourceUri: string, keyHex: string): Promise<boolean>;
  decryptFile(name: string, targetUri: string, keyHex: string): Promise<void>;
  remove(name: string): Promise<void>;
  list(): Promise<string[]>;
  wipe(): Promise<void>;
}

const native = requireOptionalNativeModule<VaultFileModule>('SkeyprVaultFile');
export const vaultFileSupported = native !== null;
export default native as VaultFileModule;
