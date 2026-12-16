/** MurmurHash3 x86 32-bit over the UTF-8 bytes of a string. */
export function murmur3(text: string, seed = 0): number {
  const data = new TextEncoder().encode(text)
  const c1 = 0xcc9e2d51
  const c2 = 0x1b873593
  let h = seed >>> 0
  const blocks = data.length >> 2
  for (let i = 0; i < blocks; i++) {
    const o = i * 4
    let k = data[o]! | (data[o + 1]! << 8) | (data[o + 2]! << 16) | (data[o + 3]! << 24)
    k = Math.imul(k, c1)
    k = (k << 15) | (k >>> 17)
    h ^= Math.imul(k, c2)
    h = (h << 13) | (h >>> 19)
    h = (Math.imul(h, 5) + 0xe6546b64) | 0
  }
  const tail = data.length & 3
  if (tail > 0) {
    let k = 0
    for (let i = tail - 1; i >= 0; i--) k = (k << 8) | data[blocks * 4 + i]!
    k = Math.imul(k, c1)
    k = (k << 15) | (k >>> 17)
    h ^= Math.imul(k, c2)
  }
  h ^= data.length
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

/** A stable number in [0, 100) for this user and purpose. */
export function bucket(purpose: string, userId: string): number {
  return (murmur3(`${purpose}:${userId}`) / 2 ** 32) * 100
}
