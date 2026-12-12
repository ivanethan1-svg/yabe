import "server-only";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { get, put } from "@vercel/blob";

// Private photo storage. In production (BLOB_READ_WRITE_TOKEN set) photos go to
// Vercel Blob as private files. In development they go to ./uploads.
// Either way they are only served through /api/photos/[id], which checks that
// the viewer is part of the deal.

const LOCAL_DIR = path.join(process.cwd(), "uploads");
const blobEnabled = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN);

export async function savePhoto(key: string, bytes: Uint8Array, contentType: string) {
  if (blobEnabled()) {
    await put(key, Buffer.from(bytes), { access: "private", contentType, addRandomSuffix: false });
    return;
  }
  // On Vercel the local disk is thrown away after each request, so a photo saved there is lost.
  if (process.env.VERCEL) throw new Error("Photo storage isn't connected (BLOB_READ_WRITE_TOKEN is missing in Vercel).");
  const file = path.join(LOCAL_DIR, key);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, bytes);
}

export async function loadPhoto(key: string): Promise<ReadableStream<Uint8Array> | Uint8Array | null> {
  if (blobEnabled()) {
    const result = await get(key, { access: "private" });
    return result?.stream ?? null;
  }
  const file = path.join(LOCAL_DIR, key);
  if (!file.startsWith(LOCAL_DIR + path.sep)) return null;
  try {
    return new Uint8Array(await readFile(file));
  } catch {
    return null;
  }
}

/** Max photo size after the browser shrinks it. Vercel's request limit is 4.5 MB. */
export const MAX_PHOTO_BYTES = 4 * 1024 * 1024;

/** Detects JPEG, PNG and WebP from the file's first bytes, rather than trusting its name. */
export function sniffImageType(b: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) return "image/webp";
  return null;
}
