// Remplace backend/services/previewStream.ts dans l'Aurral jetable : aucun appel à YouTube.
// Un titre dont la somme des codes de caractères est divisible par 5 n'a pas de version entière.
type Track = { trackName: string; durationMs?: number };

const RATE = 8000; // WAV mono, 8 bits
const HEADER = 44;

function header(size: number) {
  const head = Buffer.alloc(HEADER);
  head.write("RIFF", 0);
  head.writeUInt32LE(size + HEADER - 8, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE, 28);
  head.writeUInt16LE(1, 32);
  head.writeUInt16LE(8, 34);
  head.write("data", 36);
  head.writeUInt32LE(size, 40);
  return head;
}

export async function previewStream(track: Track, request: Request, prepare?: "resolve" | "buffer") {
  await new Promise((resolve) => setTimeout(resolve, 300));
  const sum = [...track.trackName].reduce((total, letter) => total + (letter.codePointAt(0) ?? 0), 0);
  if (sum % 5 === 0) return null;
  if (prepare) return new Response(null, { status: 204 });
  const samples = Math.round(((track.durationMs ?? 200_000) / 1000) * RATE);
  const wave = Buffer.concat([header(samples), Buffer.alloc(samples, 128)]); // silence
  const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("Range") ?? "");
  const start = match ? Number(match[1]) : 0;
  const end = match?.[2] ? Math.min(Number(match[2]), wave.length - 1) : wave.length - 1;
  if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${wave.length}` } });
  return new Response(new Uint8Array(wave.subarray(start, end + 1)), {
    status: match ? 206 : 200,
    headers: {
      "Content-Type": "audio/wav",
      "Content-Length": String(end - start + 1),
      "Accept-Ranges": "bytes",
      ...(match && { "Content-Range": `bytes ${start}-${end}/${wave.length}` }),
    },
  });
}
