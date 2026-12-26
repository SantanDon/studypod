import { createHash, pbkdf2, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(pbkdf2);

function parseBytes(encoded, length) {
  const parts = encoded.split(",");
  if (parts.length !== length || parts.some((part) =>
    !/^(0|[1-9][0-9]{0,2})$/.test(part) || Number(part) > 255
  )) return null;
  return Buffer.from(parts.map(Number));
}

// Match the existing browser account creation formats. Never use work factors
// supplied by the client, and never treat a damaged verifier as a phrase.
export async function verifyAccountRecoveryKey(input, storedHash) {
  if (typeof input !== "string" || input.length > 512 ||
      typeof storedHash !== "string" || storedHash.length > 256) return false;
  const value = input.trim().toLowerCase();
  if (!value) return false;
  if (/^[a-f0-9]{64}$/i.test(storedHash)) {
    // Earlier accounts used a recovery phrase.
    const actual = createHash("sha256").update(value).digest();
    return timingSafeEqual(actual, Buffer.from(storedHash, "hex"));
  }

  // encryptionService.hashPassword stores iterations:salt bytes:digest bytes.
  if (!/^(?:[a-f0-9]{64}|(?:[a-f0-9]{8}-){7}[a-f0-9]{8})$/.test(value)) return false;
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "100000") return false;
  const salt = parseBytes(parts[1], 16);
  const expected = parseBytes(parts[2], 32);
  if (!salt || !expected) return false;
  const actual = await derive(value.replaceAll("-", ""), salt, 100000, 32, "sha256");
  return timingSafeEqual(actual, expected);
}
