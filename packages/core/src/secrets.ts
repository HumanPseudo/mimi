import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Decrypter, Encrypter, generateHybridIdentity, identityToRecipient } from "age-encryption";
import { NameSchema } from "@harness/shared";
import { mimiHome, writeFileAtomic } from "./files";

// Files are standard age: `age -d` with the identity reads them too.
const identityPath = () => join(mimiHome(), "identity.age"); // hybrid identity, encrypted with the passphrase
const recipientPath = () => join(mimiHome(), "recipient.txt"); // public: encrypting needs no passphrase
const secretsDir = () => join(mimiHome(), "secrets");
const secretPath = (name: string) => join(secretsDir(), `${NameSchema.parse(name)}.age`);

export const hasIdentity = () => existsSync(identityPath());

/** Creates the post-quantum (ML-KEM-768 + X25519) identity, protected by `passphrase`. */
export async function initIdentity(passphrase: string) {
  if (hasIdentity()) throw new Error("identity_exists");
  if (passphrase.length < 8) throw new Error("passphrase_too_short");
  const identity = await generateHybridIdentity();
  const e = new Encrypter();
  e.setPassphrase(passphrase);
  writeFileAtomic(identityPath(), await e.encrypt(identity), 0o600);
  writeFileAtomic(recipientPath(), (await identityToRecipient(identity)) + "\n");
}

export async function setSecret(name: string, value: string) {
  if (!existsSync(recipientPath())) throw new Error("identity_missing");
  if (!value) throw new Error("secret_empty");
  const e = new Encrypter();
  e.addRecipient(readFileSync(recipientPath(), "utf8").trim());
  writeFileAtomic(secretPath(name), await e.encrypt(value), 0o600);
}

export const hasSecret = (name: string) => existsSync(secretPath(name));

export function listSecrets(): string[] {
  if (!existsSync(secretsDir())) return [];
  return readdirSync(secretsDir()).filter((f) => f.endsWith(".age")).map((f) => f.slice(0, -4)).sort();
}

export function removeSecret(name: string) {
  if (!hasSecret(name)) throw new Error("secret_not_found");
  rmSync(secretPath(name));
}

/** The unlocked identity. Lives only in this process; there is no way to print a secret. */
export class Vault {
  private constructor(
    private readonly identity: string,
    private readonly onAccess?: (name: string) => void,
  ) {}

  static async unlock(passphrase: string, onAccess?: (name: string) => void): Promise<Vault> {
    if (!hasIdentity()) throw new Error("identity_missing");
    const d = new Decrypter();
    d.addPassphrase(passphrase);
    let identity: string;
    try {
      identity = await d.decrypt(new Uint8Array(readFileSync(identityPath())), "text");
    } catch {
      throw new Error("passphrase_invalid");
    }
    return new Vault(identity.trim(), onAccess);
  }

  async get(name: string): Promise<string> {
    if (!hasSecret(name)) throw new Error(`secret_not_found:${name}`);
    const d = new Decrypter();
    d.addIdentity(this.identity);
    const value = await d.decrypt(new Uint8Array(readFileSync(secretPath(name))), "text");
    this.onAccess?.(name);
    return value;
  }
}
