'use strict';
/** The library as single items (card/…, deck/…, review/…, source/…, settings), so two devices can join theirs. */
function syncItems(state, readSource) {
  const items = { settings: state.settings };
  for (const p of Object.values(state.propositions)) items[`card/${p.id}`] = p;
  for (const d of state.decks) items[`deck/${d.id}`] = d;
  for (const r of state.reviews) items[`review/${r.id}`] = r;
  for (const s of Object.values(state.fileSources ?? {})) items[`source/${s.id}`] = { record: s, markdown: readSource(s.id) };
  return items;
}
/** Items arrive kind by kind in any order; a deck only shows the cards that exist. */
function applySyncItems(state, changes) {
  for (const { name, value } of changes) {
    const at = name.indexOf('/'), kind = at < 0 ? name : name.slice(0, at), id = name.slice(at + 1);
    if (['__proto__', 'constructor', 'prototype'].includes(id)) throw new Error('Invalid item name.');
    const list = kind === 'deck' ? state.decks : kind === 'review' ? state.reviews : null;
    if (kind === 'settings') { if (value) state.settings = value; }
    else if (kind === 'card') { if (value) state.propositions[id] = value; else { delete state.propositions[id]; for (const d of state.decks) d.propositionIds = d.propositionIds.filter(p => p !== id); } }
    else if (list) {
      const index = list.findIndex(item => item.id === id);
      if (index >= 0) list.splice(index, 1, ...(value ? [value] : [])); else if (value) list.push(value);
    } else if (kind === 'source') {
      if (value) (state.fileSources ??= {})[id] = value.record;
      else if (state.fileSources?.[id]) { delete state.fileSources[id]; (state.pendingSourceRemovals ??= []).push(id); }
    } else throw new Error('Unknown item.');
  }
  state.reviews.sort((a, b) => a.at - b.at);
}
module.exports = { syncItems, applySyncItems };
