// Small crypto helpers shared by sessions, admin sessions and password resets.
// Tokens handed to browsers are random 256-bit values; the database only ever stores
// their SHA-256, so a leaked database copy (backup, export, D1 Time Travel restore)
// does not contain usable session cookies or reset links.

export function randomHex(bytes = 32): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}
