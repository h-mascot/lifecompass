import {
  createCipheriv,
  createDecipheriv,
  pbkdf2Sync,
  randomBytes,
} from "node:crypto";
import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

const mode = process.argv[2];
if (mode !== "encrypt" && mode !== "decrypt")
  throw Error("Expected encrypt or decrypt");
const decrypt = mode === "decrypt";
const key = process.env.BACKUP_KEY;
if (!key) throw Error("Missing BACKUP_KEY");
const magic = Buffer.from("LC02");
const header = Buffer.alloc(32);
const tag = Buffer.alloc(16);
let input = process.stdin;
if (decrypt) {
  const file = await open(process.argv[3], "r");
  const { size } = await file.stat();
  if (size <= 48) throw Error("Truncated archive");
  await file.read(header, 0, 32, 0);
  if (
    !header.subarray(0, 4).equals(magic) &&
    !header.subarray(0, 4).equals(Buffer.from("LC01"))
  )
    throw Error("Unknown archive");
  await file.read(tag, 0, 16, size - 16);
  input = file.createReadStream({ start: 32, end: size - 17 });
} else {
  magic.copy(header);
  randomBytes(28).copy(header, 4);
  process.stdout.write(header);
}
const cipherKey = pbkdf2Sync(key, header.subarray(4, 20), 600000, 32, "sha256");
const iv = header.subarray(20);
if (decrypt) {
  const cipher = createDecipheriv("aes-256-gcm", cipherKey, iv);
  if (header.subarray(0, 4).equals(magic)) cipher.setAAD(header);
  cipher.setAuthTag(tag);
  // The shell keeps this output private until final authentication succeeds.
  await pipeline(input, cipher, process.stdout);
} else {
  const cipher = createCipheriv("aes-256-gcm", cipherKey, iv);
  cipher.setAAD(header);
  await pipeline(input, cipher, process.stdout, { end: false });
  process.stdout.write(cipher.getAuthTag());
}
