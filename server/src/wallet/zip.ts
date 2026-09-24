import { crc32 } from "node:zlib";

/**
 * A minimal ZIP writer.
 *
 * A `.pkpass` is a ZIP archive, and the only features it needs are the ones here: stored
 * (uncompressed) entries, no directories, no encryption, no Zip64. That is a small enough
 * target to write correctly and test exhaustively, which is a better trade than a
 * dependency whose surface is a hundred times what we use.
 *
 * Entries are stored rather than deflated on purpose: a pass is a handful of small JSON
 * and PNG files, the PNGs are already compressed, and stored entries make the output
 * byte-for-byte reproducible — which matters, because the manifest hashes these bytes.
 */

export interface ZipEntry {
  name: string;
  data: Buffer;
}

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL = 0x06054b50;

/** Stored, no compression. */
const METHOD_STORE = 0;
/** Bit 11: the filename is UTF-8. */
const FLAG_UTF8 = 0x0800;

export function createZip(entries: readonly ZipEntry[]): Buffer {
  if (entries.length === 0) throw new Error("A ZIP needs at least one entry");

  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.name.includes("\\") || entry.name.startsWith("/") || entry.name.includes("..")) {
      // The archive is built from our own data, but a name that could escape on extraction
      // is a bug worth refusing rather than shipping to a user's device.
      throw new Error(`Unsafe entry name: ${entry.name}`);
    }
    if (seen.has(entry.name)) throw new Error(`Duplicate entry: ${entry.name}`);
    seen.add(entry.name);
  }

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const crc = crc32(entry.data);
    const size = entry.data.byteLength;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_HEADER, 0);
    local.writeUInt16LE(20, 4); // version needed: 2.0
    local.writeUInt16LE(FLAG_UTF8, 6);
    local.writeUInt16LE(METHOD_STORE, 8);
    // A fixed timestamp keeps the output reproducible; passes carry their own dates.
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0x0021, 12); // date: 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(size, 18); // compressed
    local.writeUInt32LE(size, 22); // uncompressed
    local.writeUInt16LE(name.byteLength, 26);
    local.writeUInt16LE(0, 28); // no extra field

    localParts.push(local, name, entry.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL_HEADER, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(FLAG_UTF8, 8);
    central.writeUInt16LE(METHOD_STORE, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x0021, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(size, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.byteLength, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk number
    central.writeUInt16LE(0, 36); // internal attributes
    central.writeUInt32LE(0, 38); // external attributes
    central.writeUInt32LE(offset, 42);

    centralParts.push(central, name);
    offset += local.byteLength + name.byteLength + size;
  }

  const centralDirectory = Buffer.concat(centralParts);

  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_OF_CENTRAL, 0);
  end.writeUInt16LE(0, 4); // this disk
  end.writeUInt16LE(0, 6); // disk with central directory
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.byteLength, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, centralDirectory, end]);
}
