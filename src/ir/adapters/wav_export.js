// Overloom IR Edge Adapter — PCM Float32 -> 16-bit PCM WAV Encoder.

'use strict';

const fs = require('fs');

function encodeWav16(samples, sampleRate = 22050, channels = 1) {
    const numSamples = samples.length;
    const dataBytes = numSamples * 2;
    const buf = new ArrayBuffer(44 + dataBytes);
    const v = new DataView(buf);

    function writeStr(off, s) {
        for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
    }

    writeStr(0, 'RIFF');
    v.setUint32(4, 36 + dataBytes, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); // PCM
    v.setUint16(22, channels, true);
    v.setUint32(24, sampleRate, true);
    v.setUint32(28, sampleRate * channels * 2, true);
    v.setUint16(32, channels * 2, true);
    v.setUint16(34, 16, true);
    writeStr(36, 'data');
    v.setUint32(40, dataBytes, true);

    let off = 44;
    for (let i = 0; i < numSamples; i++) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        v.setInt16(off, s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), true);
        off += 2;
    }
    return new Uint8Array(buf);
}

function saveWavFile(filePath, samples, sampleRate = 22050, channels = 1) {
    const bytes = encodeWav16(samples, sampleRate, channels);
    fs.writeFileSync(filePath, bytes);
    return filePath;
}

module.exports = { encodeWav16, saveWavFile };
