// Overloom IR — Project Persistence (.overloom.json) & Recent Projects Catalog.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { FlowGraph } = require('./graph.js');

function getProjectsDir() {
    const base = (typeof bro !== 'undefined' && bro.app && bro.app.dataDir)
        ? bro.app.dataDir
        : path.join(os.tmpdir(), 'overloom-data');
    const dir = path.join(base, 'projects');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function sanitizeFileSlug(name) {
    return String(name || 'project')
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'project';
}

function saveProjectFile(graph, filePath = null) {
    const target = filePath || path.join(getProjectsDir(), `${sanitizeFileSlug(graph.name)}.overloom.json`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const payload = {
        format: 'overloom-project',
        version: 1,
        savedAt: new Date().toISOString(),
        graph: graph.toJSON(),
    };
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
    fs.renameSync(tmp, target);
    return target;
}

function loadProjectFile(filePath) {
    if (!fs.existsSync(filePath)) throw new Error(`Project file not found: ${filePath}`);
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const gData = raw && raw.graph ? raw.graph : raw;
    return {
        path: filePath,
        savedAt: raw && raw.savedAt ? raw.savedAt : null,
        graph: FlowGraph.fromJSON(gData),
    };
}

function listSavedProjects() {
    const dir = getProjectsDir();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return []; }
    const out = [];
    for (const ent of entries) {
        if (!ent.isFile() || !ent.name.endsWith('.overloom.json')) continue;
        const full = path.join(dir, ent.name);
        try {
            const st = fs.statSync(full);
            out.push({ name: ent.name.replace(/\.overloom\.json$/, ''), path: full, mtimeMs: st.mtimeMs, bytes: st.size });
        } catch (_) {}
    }
    out.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return out;
}

module.exports = {
    getProjectsDir,
    saveProjectFile,
    loadProjectFile,
    listSavedProjects,
};
