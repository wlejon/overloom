// Overloom Studio — one run at a time: progress for each step, where it runs, elapsed time,
// cancel, and the outcome handed back to the app. A second Run while one is going does not
// restart it; Cancel (or Esc) stops it.

'use strict';

const PANEL_DELAY_MS = 350; // quick re-grades finish before the panel would flash up

function tidyDetail(detail) {
    return String(detail || '')
        .replace(/\.{2,}$/, '')
        .replace(/(\d+)\s*\/\s*(\d+)/, '$1 of $2')
        .trim();
}

class RunController {
    /** `host` callbacks: onBegin(run), onStart(run) (the panel shows), onUpdate(run), onPreview(preview), onDone(res, run, opts),
     *  onCancelled(run), onError(err, run, nodeId), onEnd(run), labelFor(nodeId), toast(msg). */
    constructor(hub, host) {
        this.hub = hub;
        this.host = host;
        this.current = null;
        this.runCount = 0; // runs started, for tests and diagnostics
        hub.onEvent((evt) => this._onEvent(evt));
    }

    get running() { return Boolean(this.current); }

    async run(graph, opts = {}) {
        if (this.current) {
            this.host.toast('Already running. Press Esc or Cancel to stop it.');
            return null;
        }
        const runId = `run_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e4)}`;
        let plan;
        try {
            plan = this.hub.planRoutes(graph);
        } catch (err) {
            this.host.onError(err, null, null);
            return null;
        }
        const steps = plan.order.map((nid) => {
            const node = graph.getNode(nid);
            const route = plan.routePlan[nid];
            const bp = this.hub.blueprints.get(node.blueprint);
            return {
                nodeId: nid,
                title: node.title || nid,
                state: 'pending',
                ms: 0,
                heavy: Boolean(bp && bp.kind === 'model'),
                where: route ? this.host.labelFor(route.nodeId) : '',
            };
        });
        const firstHeavy = steps.find((s) => s.heavy) || steps[0];
        const run = {
            runId,
            startedAt: Date.now(),
            steps,
            phase: 'Starting',
            where: firstHeavy ? firstHeavy.where : '',
            pct: NaN,
            cancelled: false,
            panelShown: false,
            opts,
        };
        this.current = run;
        this.runCount++;
        if (this.host.onBegin) this.host.onBegin(run);
        run.panelTimer = setTimeout(() => {
            if (this.current === run) {
                run.panelShown = true;
                this.host.onStart(run);
            }
        }, opts.quiet ? 1500 : PANEL_DELAY_MS);
        this._taskbar('indeterminate');

        let res = null;
        try {
            res = await this.hub.runFlow(graph, { runId, bypassCache: Boolean(opts.bypassCache) });
        } catch (err) {
            this._finish(run);
            if (run.cancelled || (err && err.cancelled)) this.host.onCancelled(run);
            else {
                const failed = run.steps.find((s) => s.state === 'running');
                this._taskbar('error');
                this.host.onError(err, run, failed ? failed.nodeId : null);
            }
            return null;
        }
        this._finish(run);
        if (run.cancelled || !res || res.cancelled) {
            this.host.onCancelled(run);
            return null;
        }
        this.host.onDone(res, run, opts);
        return res;
    }

    async cancel() {
        const run = this.current;
        if (!run || run.cancelled) return;
        run.cancelled = true;
        run.phase = 'Cancelling';
        this.host.onUpdate(run);
        try { await this.hub.cancelRun(run.runId); } catch (_) {}
    }

    _finish(run) {
        clearTimeout(run.panelTimer);
        if (this.current === run) this.current = null;
        this._taskbar('none');
        this.host.onEnd(run);
    }

    _taskbar(state, pct = 0) {
        try {
            if (typeof bro !== 'undefined' && bro.window && typeof bro.window.setProgress === 'function') {
                bro.window.setProgress(state, pct);
            }
        } catch (_) {}
    }

    _onEvent(evt) {
        const run = this.current;
        if (!run || (evt.runId && evt.runId !== run.runId)) {
            return;
        }
        const step = evt.nodeId ? run.steps.find((s) => s.nodeId === evt.nodeId) : null;
        if (evt.type === 'node:start' && step) {
            step.state = 'running';
            step.startedAt = Date.now();
            run.phase = step.title;
            run.where = step.where;
            run.nodeFrac = 0;
        } else if (evt.type === 'node:progress' && step) {
            const detail = tidyDetail(evt.detail);
            if (detail && detail !== 'Done') run.phase = `${step.title}: ${detail}`;
            run.nodeFrac = evt.totalSteps ? evt.step / evt.totalSteps : 0;
        } else if (evt.type === 'node:done' && step) {
            step.state = evt.cached ? 'cached' : 'done';
            step.ms = evt.elapsedMs || (step.startedAt ? Date.now() - step.startedAt : 0);
            run.nodeFrac = 0;
        } else if (evt.type === 'node:preview') {
            this.host.onPreview(evt.preview);
            return;
        } else {
            return;
        }
        const finished = run.steps.filter((s) => s.state === 'done' || s.state === 'cached').length;
        const weightTotal = run.steps.length || 1;
        const anyProgress = finished > 0 || run.nodeFrac > 0;
        run.pct = anyProgress ? ((finished + (run.nodeFrac || 0)) / weightTotal) * 100 : NaN;
        if (anyProgress) this._taskbar('normal', run.pct);
        if (run.panelShown) this.host.onUpdate(run);
    }
}

module.exports = { RunController };
