/** Complementary error function, relative error below 1.2e-7 (Numerical Recipes, erfcc). */
export function erfc(x: number): number {
  const z = Math.abs(x)
  const t = 1 / (1 + 0.5 * z)
  const poly = -z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 +
    t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))
  const r = t * Math.exp(poly)
  return x >= 0 ? r : 2 - r
}

export const twoSidedP = (z: number): number => Math.min(1, erfc(Math.abs(z) / Math.SQRT2))
export const Z95 = 1.959963984540054

/** Running totals for one arm: enough to get a mean and a variance, never the raw rows. */
export interface ArmStats { users: number; sum: number; sumSquares: number; active: number }
export const emptyArm = (): ArmStats => ({ users: 0, sum: 0, sumSquares: 0, active: 0 })
export const mean = (a: ArmStats): number => (a.users ? a.sum / a.users : 0)
export function variance(a: ArmStats): number {
  if (a.users < 2) return 0
  return Math.max(0, (a.sumSquares - (a.sum * a.sum) / a.users) / (a.users - 1))
}

export interface Comparison {
  diff: number
  /** A classic 95% interval. Right if you look exactly once. */
  classic: { low: number; high: number; p: number }
  /** An interval that stays right however often you look. */
  sequential: { low: number; high: number; p: number }
}

/**
 * Compares two arms. The sequential interval is the mixture sequential probability ratio test
 * with a normal prior of standard deviation `tau` on the effect. `tau` must be fixed before the
 * data arrives: it decides where the test is most sensitive, not whether it is valid.
 */
export function compare(control: ArmStats, treatment: ArmStats, tau: number, alpha = 0.05): Comparison | null {
  if (control.users < 2 || treatment.users < 2) return null
  const diff = mean(treatment) - mean(control)
  const v = variance(control) / control.users + variance(treatment) / treatment.users
  if (v === 0) return null
  const se = Math.sqrt(v)
  const t2 = tau * tau
  const halfWidth = Math.sqrt(((2 * v * (v + t2)) / t2) * (Math.log(1 / alpha) + 0.5 * Math.log((v + t2) / v)))
  const logRatio = 0.5 * Math.log(v / (v + t2)) + (t2 * diff * diff) / (2 * v * (v + t2))
  return {
    diff,
    classic: { low: diff - Z95 * se, high: diff + Z95 * se, p: twoSidedP(diff / se) },
    sequential: { low: diff - halfWidth, high: diff + halfWidth, p: Math.min(1, Math.exp(-logRatio)) },
  }
}

/** Sample ratio mismatch: how surprising this split is if assignment really used `treatmentShare`. */
export function splitP(control: number, treatment: number, treatmentShare: number): number {
  const total = control + treatment
  if (total === 0) return 1
  const expected = (total * treatmentShare) / 100
  const chi2 = (treatment - expected) ** 2 / expected + (control - (total - expected)) ** 2 / (total - expected)
  return Math.min(1, erfc(Math.sqrt(chi2 / 2)))
}
