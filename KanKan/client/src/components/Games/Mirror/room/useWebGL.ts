import { useEffect, useState } from 'react';

let cached: boolean | null = null;

function probe(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    return !!gl;
  } catch {
    return false;
  }
}

/** Whether the device can render the 360° room; false means the painted fallback is used. */
export function useWebGL(): boolean {
  const [ok, setOk] = useState<boolean>(() => {
    if (cached !== null) return cached;
    cached = probe();
    return cached;
  });
  useEffect(() => { setOk(cached ?? probe()); }, []);
  return ok;
}