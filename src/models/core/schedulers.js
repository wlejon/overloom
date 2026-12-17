// Overloom Models Core — Unified Diffusion & Flow-Matching Schedulers.
// Supports LCM, Euler, Euler Ancestral, DDIM, DPM-Solver++ (2M), and Rectified Flow,
// plus img2img noise injection and inpainting mask latent blending.

'use strict';

function buildScaledLinearAlphas(numTrainSteps = 1000, betaStart = 0.00085, betaEnd = 0.012) {
    const out = new Float64Array(numTrainSteps);
    const s0 = Math.sqrt(betaStart);
    const s1 = Math.sqrt(betaEnd);
    let prod = 1.0;
    for (let i = 0; i < numTrainSteps; i++) {
        const b = Math.pow(s0 + (s1 - s0) * (i / (numTrainSteps - 1)), 2);
        prod *= (1.0 - b);
        out[i] = prod;
    }
    return out;
}

function buildLinearAlphas(numTrainSteps = 1000, betaStart = 0.0001, betaEnd = 0.02) {
    const out = new Float64Array(numTrainSteps);
    let prod = 1.0;
    for (let i = 0; i < numTrainSteps; i++) {
        const b = betaStart + (betaEnd - betaStart) * (i / (numTrainSteps - 1));
        prod *= (1.0 - b);
        out[i] = prod;
    }
    return out;
}

const SD15_ALPHAS = buildScaledLinearAlphas();
const PIXART_ALPHAS = buildLinearAlphas(1000, 0.0001, 0.02);

function buildTimesteps(schedulerName, steps, { origSteps = 50, maxTrainStep = 999, strength = 1.0 } = {}) {
    const n = Math.max(1, Math.round(steps));
    let full;
    if (schedulerName === 'lcm') {
        const k = Math.floor(1000 / origSteps);
        const orig = [];
        for (let i = 0; i < origSteps; i++) orig.push((i + 1) * k - 1);
        full = [];
        const stride = origSteps / n;
        for (let i = 0; i < n; i++) {
            const idx = Math.max(0, Math.min(origSteps - 1, Math.floor((origSteps - 1) - i * stride)));
            full.push(orig[idx]);
        }
    } else if (schedulerName === 'flow_match') {
        full = [];
        for (let i = 0; i < n; i++) {
            full.push(1.0 - i / n); // sigma in (0, 1]
        }
    } else {
        // Uniform descending schedule for ddim / euler / euler_a / dpmpp_2m
        full = [];
        if (n === 1) {
            full.push(maxTrainStep);
        } else {
            for (let i = 0; i < n; i++) {
                full.push(Math.round(maxTrainStep * (1.0 - i / (n - 1))));
            }
        }
    }

    const clampedStrength = Math.max(0.05, Math.min(1.0, Number(strength ?? 1.0)));
    if (clampedStrength >= 0.999) return full;
    const keepCount = Math.max(1, Math.round(full.length * clampedStrength));
    return full.slice(full.length - keepCount);
}

/**
 * Adds forward-process noise to a clean encoded latent for img2img / inpainting at timestep `ts`.
 */
function addNoiseToLatent(cleanLatent, noise, ts, alphas = SD15_ALPHAS) {
    const a = alphas[Math.max(0, Math.min(alphas.length - 1, Math.round(ts)))];
    const sA = Math.sqrt(a);
    const s1A = Math.sqrt(1.0 - a);
    const out = new Float32Array(cleanLatent.length);
    for (let i = 0; i < cleanLatent.length; i++) {
        out[i] = sA * cleanLatent[i] + s1A * noise[i];
    }
    return out;
}

/**
 * Blends denoised latent with noisy original latent outside the inpaint mask (mask=1 -> generate, 0 -> preserve).
 */
function blendInpaintLatent(currentLatent, cleanOrigLatent, noise, maskLatent, ts, C, HW, alphas = SD15_ALPHAS) {
    const noisyOrig = addNoiseToLatent(cleanOrigLatent, noise, ts, alphas);
    const out = new Float32Array(currentLatent.length);
    for (let c = 0; c < C; c++) {
        const base = c * HW;
        for (let i = 0; i < HW; i++) {
            const m = maskLatent[i];
            out[base + i] = currentLatent[base + i] * m + noisyOrig[base + i] * (1.0 - m);
        }
    }
    return out;
}

/**
 * Performs one step of LCM / DDIM / Euler / Euler-A / DPM-Solver++ (2M) on host Float32Arrays.
 * Returns { nextLatent, x0Pred, state }.
 */
function schedulerStep(schedulerName, latHost, epsHost, stepIndex, timesteps, {
    alphas = SD15_ALPHAS,
    noiseFn = null,
    state = {},
} = {}) {
    const ts = timesteps[stepIndex];
    const isLast = stepIndex >= timesteps.length - 1;
    const len = latHost.length;

    if (schedulerName === 'flow_match') {
        const sigma = ts;
        const sigmaNext = isLast ? 0.0 : timesteps[stepIndex + 1];
        const dt = sigmaNext - sigma; // negative
        const nextLatent = new Float32Array(len);
        const x0Pred = new Float32Array(len);
        for (let i = 0; i < len; i++) {
            x0Pred[i] = latHost[i] - sigma * epsHost[i];
            nextLatent[i] = latHost[i] + dt * epsHost[i];
        }
        return { nextLatent, x0Pred, state };
    }

    const a = alphas[Math.max(0, Math.min(alphas.length - 1, Math.round(ts)))];
    const sqrtA = Math.sqrt(a);
    const sqrt1mA = Math.sqrt(1.0 - a);

    const x0Pred = new Float32Array(len);
    for (let i = 0; i < len; i++) {
        x0Pred[i] = (latHost[i] - sqrt1mA * epsHost[i]) / sqrtA;
    }

    if (isLast) {
        return { nextLatent: x0Pred, x0Pred, state };
    }

    const nextTs = timesteps[stepIndex + 1];
    const aNext = alphas[Math.max(0, Math.min(alphas.length - 1, Math.round(nextTs)))];
    const sqrtANext = Math.sqrt(aNext);
    const sqrt1mANext = Math.sqrt(1.0 - aNext);
    const nextLatent = new Float32Array(len);

    if (schedulerName === 'lcm') {
        const z = noiseFn ? noiseFn(stepIndex + 1) : new Float32Array(len);
        for (let i = 0; i < len; i++) {
            nextLatent[i] = sqrtANext * x0Pred[i] + sqrt1mANext * z[i];
        }
        return { nextLatent, x0Pred, state };
    }

    if (schedulerName === 'euler_a') {
        const sigma = sqrt1mA / sqrtA;
        const sigmaNext = sqrt1mANext / sqrtANext;
        const sigmaUp = Math.min(sigmaNext, Math.sqrt((sigmaNext * sigmaNext * (sigma * sigma - sigmaNext * sigmaNext)) / (sigma * sigma + 1e-8)));
        const sigmaDown = Math.sqrt(Math.max(0, sigmaNext * sigmaNext - sigmaUp * sigmaUp));
        const z = noiseFn ? noiseFn(stepIndex + 1) : new Float32Array(len);
        const scalePrev = 1.0 / sqrtA;
        const scaleNext = sqrtANext;
        for (let i = 0; i < len; i++) {
            const xScaled = latHost[i] * scalePrev;
            const d = (xScaled - x0Pred[i]) / (sigma + 1e-8);
            const xNext = xScaled + d * (sigmaDown - sigma) + z[i] * sigmaUp;
            nextLatent[i] = xNext * scaleNext;
        }
        return { nextLatent, x0Pred, state };
    }

    if (schedulerName === 'dpmpp_2m') {
        // Second-order multistep DPM-Solver++ in log-SNR (lambda) space
        const lam = Math.log(sqrtA / (sqrt1mA + 1e-8));
        const lamNext = Math.log(sqrtANext / (sqrt1mANext + 1e-8));
        const h = lamNext - lam;
        const expNegH = Math.exp(-h);
        const coeffX = sqrt1mANext / (sqrt1mA + 1e-8);
        const coeffD = sqrtANext * (1.0 - expNegH);

        if (state.prevX0 && state.prevH) {
            const r = state.prevH / (h + 1e-8);
            const inv2r = 0.5 / Math.max(0.1, r);
            for (let i = 0; i < len; i++) {
                const d1 = (1.0 + inv2r) * x0Pred[i] - inv2r * state.prevX0[i];
                nextLatent[i] = coeffX * latHost[i] + coeffD * d1;
            }
        } else {
            for (let i = 0; i < len; i++) {
                nextLatent[i] = coeffX * latHost[i] + coeffD * x0Pred[i];
            }
        }
        return {
            nextLatent,
            x0Pred,
            state: { prevX0: x0Pred, prevH: h },
        };
    }

    // DDIM / Euler deterministic ODE step (eta = 0)
    for (let i = 0; i < len; i++) {
        nextLatent[i] = sqrtANext * x0Pred[i] + sqrt1mANext * epsHost[i];
    }
    return { nextLatent, x0Pred, state };
}

module.exports = {
    SD15_ALPHAS,
    PIXART_ALPHAS,
    buildScaledLinearAlphas,
    buildLinearAlphas,
    buildTimesteps,
    addNoiseToLatent,
    blendInpaintLatent,
    schedulerStep,
};
