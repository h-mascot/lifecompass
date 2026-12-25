import { Failure } from "./database";
export async function readBody(req: Request, action: string) {
  const max =
    action === "import"
      ? 5242880
      : action === "save" || action === "upgrade"
        ? 524288
        : 16384;
  const reader = req.body?.getReader();
  if (!reader) return "";
  let size = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      void reader.cancel().catch(() => {});
      throw new Failure(413, "Request too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size).toString();
}
