import { randomInt } from "node:crypto";

/** Returns a new list in random order (Fisher-Yates with a cryptographic random source). */
export function shuffleList(list, rand = randomInt) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
