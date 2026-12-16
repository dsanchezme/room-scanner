/**
 * NVIDIA GPU detection from `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits`.
 * Pure parsing; `main.ts` runs the command. No output (no driver, no NVIDIA card) means CPU.
 */

export interface GpuInfo {
  name: string;
  memoryMb: number;
}

export function parseNvidiaSmi(output: string): GpuInfo[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.split(',').map((s) => s.trim()))
    .filter((parts) => parts.length >= 2 && parts[0] && Number.isFinite(Number(parts[1])))
    .map(([name, memory]) => ({ name, memoryMb: Number(memory) }));
}

/** CUDA builds need a card; below 2 GB the dense step would not fit, so the CPU is safer. */
export const MIN_GPU_MB = 2048;

export function pickGpu(gpus: readonly GpuInfo[], device: 'auto' | 'cpu'): GpuInfo | null {
  if (device === 'cpu') return null;
  const best = [...gpus].sort((a, b) => b.memoryMb - a.memoryMb)[0];
  return best && best.memoryMb >= MIN_GPU_MB ? best : null;
}
