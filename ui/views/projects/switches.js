// @ts-check
// Projects tab: the per-project switches for what autobots may do on its own.
import { api } from '../../lib/api.js';
import { toast } from '../../lib/dialog.js';
import { $, h } from '../../lib/dom.js';
import { render } from '../../shell/render.js';
import { S, SWITCHES, SWITCH_SAID, switchOn } from '../../state.js';

/** Flip one switch: show it at once, then tell the runner; put it back if the runner says no. */
async function setSwitch(name, key, on) {
  const r = S.repos.find((x) => x.name === name);
  if (!r) return;
  const prev = r.switches;
  r.switches = { ...(prev || {}), [key]: on };
  render(true);
  $(`tr.p-row[data-name="${CSS.escape(name)}"] [data-switch="${key}"]`)?.focus({ preventScroll: true });
  try {
    await api('/api/repos/switch', { repo: name, key, on });
    toast(`${SWITCH_SAID[key]} ${on ? 'on' : 'off'} for ${name}`, false, { label: 'Undo', icon: 'undo', run: () => setSwitch(name, key, !on) });
  } catch (e) {
    r.switches = prev;
    render(true);
    toast(`Could not change ${name}: ${e.message}`, true);
  }
}

/** One table cell per switch: a toggle. On wide screens the column header names it; on narrow ones its own label does. */
export function switchCells(r, ro) {
  return SWITCHES.map(([k, label, tip]) => {
    const lock = r.locked?.[k];
    const on = !lock && switchOn(r, k);
    const why = lock ? `${label}: ${tip}.\n${lock}.` : `${label}: ${tip}.\n${on ? 'On' : 'Off'}${ro ? '' : `. Click to turn ${on ? 'off' : 'on'}`}.`;
    return h('td', { class: 'p-sw', 'data-col': k },
      h('button', { type: 'button', role: 'switch', class: `sw${on ? ' on' : ''}${lock ? ' locked' : ''}`, 'data-switch': k, 'aria-checked': String(on), 'aria-label': `${label} for ${r.name}`, title: why, disabled: ro || !!lock || null,
        onclick: () => setSwitch(r.name, k, !on) },
        h('span', { class: 'sw-knob' })));
  });
}
