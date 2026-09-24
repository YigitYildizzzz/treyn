import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Document storage.
 *
 * Deliberately a three-method interface, because the implementation behind it is going to
 * change: local disk now, object storage later. Everything upstream works against
 * `Storage`, so that swap is one file rather than a search for `fs` calls.
 *
 * What does not change with the implementation: keys are derived from content hashes, so
 * the same file uploaded twice occupies one key and cannot cost a user two quota units.
 */

export interface Storage {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

export function contentHash(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * Object keys are `<owner>/<hash>`, so a document is scoped to the user who uploaded it
 * even though the hash alone would be unique. Two users who upload the same PDF get two
 * objects — sharing storage between accounts would leak the fact that they both have it.
 */
export function objectKey(ownerId: string, hash: string): string {
  return `${ownerId}/${hash}`;
}

export class LocalStorage implements Storage {
  readonly #root: string;

  constructor(root: string) {
    this.#root = root;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const target = this.resolve(key);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, data);
  }

  async get(key: string): Promise<Buffer> {
    return readFile(this.resolve(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
  }

  /**
   * Keys come from the database, but a key is still a path, and a path is still the
   * oldest way to read a file you were not meant to read. Anything that escapes the root
   * is rejected rather than normalised.
   */
  private resolve(key: string): string {
    const target = path.resolve(this.#root, key);
    const root = path.resolve(this.#root);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new Error(`Refusing to access a path outside the store: ${key}`);
    }
    return target;
  }
}

let instance: Storage | null = null;

export function storage(): Storage {
  if (!instance) {
    instance = new LocalStorage(process.env.STORAGE_ROOT ?? ".storage");
  }
  return instance;
}

/** Test seam: swap in a fake without touching the filesystem. */
export function setStorageForTesting(value: Storage | null): void {
  instance = value;
}
