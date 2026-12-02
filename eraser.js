(() => {
  'use strict';

  const documents = {
    product: {
      lines: [
        ['offer', 'We offer free delivery across Canada.'],
        ['shipping', 'Shipping is included in the price.'],
        ['returns', 'The same offer applies to returns.'],
        ['tracking', 'Customers can track their shipments online.']
      ]
    },
    work: {
      lines: [['work', 'I worked in Montreal for three years.']]
    }
  };

  // The two AI conditions share a frozen set of candidates for an offline comparison.
  const units = {
    price: { name: 'Free shipping', parts: [
      { id: 'offer', hit: 'free' },
      { id: 'shipping', hit: 'Shipping is included in the price.' },
      { id: 'returns', hit: 'The same offer applies to returns.', uncertain: true }
    ] },
    region: { name: 'Delivery region', parts: [{ id: 'offer', hit: 'across Canada' }] },
    tracking: { name: 'Shipment tracking', parts: [
      { id: 'tracking', hit: 'Customers can track their shipments online.' }
    ] },
    service: { name: 'Delivery service', parts: [
      { id: 'offer', hit: 'delivery', wholeLine: true },
      { id: 'shipping', hit: 'Shipping is included in the price.', relatedOnly: true },
      { id: 'tracking', hit: 'Customers can track their shipments online.', relatedOnly: true, uncertain: true },
      { id: 'returns', hit: 'The same offer applies to returns.', relatedOnly: true, uncertain: true }
    ] },
    action: { name: 'Work activity', parts: [{ id: 'work', hit: 'worked', replace: 'was' }] },
    location: { name: 'Location', parts: [{ id: 'work', hit: 'in Montreal' }] },
    duration: { name: 'Duration', parts: [{ id: 'work', hit: 'for three years' }] }
  };

  const escape = (value) => String(value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
  const wordPattern = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;

  window.initEraser = function initEraser(root) {
    if (root.dataset.eraserReady) return;
    root.dataset.eraserReady = 'true';
    root.innerHTML = `
      <div class="eh-controls">
        <div class="eh-methods" role="group" aria-label="Editing method">
          <button type="button" data-eh-mode="eraser">Semantic eraser</button>
          <button type="button" data-eh-mode="menu">AI menu</button>
          <button type="button" data-eh-mode="manual">Word deletion</button>
        </div>
        <label class="eh-picker"><span class="eh-sr">Sample document</span>
          <select data-eh-example aria-label="Sample document">
            <option value="product">Product description</option>
            <option value="work">Work history</option>
          </select>
        </label>
      </div>
      <div class="eh-sheet">
        <div class="eh-topline">
          <span class="eh-title"></span>
          <button type="button" class="eh-quiet" data-eh-reset>Reset</button>
        </div>
        <div class="eh-surface" aria-label="Document editing surface">
          <div class="eh-lines"></div>
          <span class="eh-trail" hidden></span><span class="eh-finger" hidden></span>
        </div>
        <div class="eh-intents" hidden role="group" aria-label="Removal target">
          <span class="eh-intent-question"></span><div class="eh-intent-options"></div>
        </div>
        <div class="eh-instruction" aria-live="polite"></div>
      </div>
      <div class="eh-review">
        <div class="eh-review-text" aria-live="polite">
          <strong class="eh-stage"></strong><span class="eh-summary"></span>
        </div>
        <div class="eh-actions">
          <button type="button" data-eh-next hidden></button>
          <button type="button" data-eh-apply hidden>Apply edit</button>
          <button type="button" data-eh-undo hidden>Undo</button>
        </div>
      </div>
      <label class="eh-variant"><input type="checkbox" data-eh-variant> Include an ambiguous claim about returns</label>
    `;
    const $ = sel => root.querySelector(sel);
    const surface = $('.eh-surface');
    const content = $('.eh-lines');
    const next = $('[data-eh-next]');
    const apply = $('[data-eh-apply]');
    const undo = $('[data-eh-undo]');
    let mode = 'eraser', documentId = 'product', ambiguous = false;
    let lines, history, selection, manual, receipt, touched, gesture = null;
    let lastPointerUp = -Infinity;

    function activeUnits() {
      const result = [];
      for (const [unit, definition] of Object.entries(units)) {
        for (const part of definition.parts) {
          const text = lines.get(part.id) || '';
          let hit = part.hit, replace = part.replace || '', blocked = '';
          // A duration must still have an event. After earlier edits the last
          // remaining claim can instead be removed as one complete sentence.
          if (unit === 'action' && text === 'I worked for three years.' ||
              unit === 'location' && text === 'I was in Montreal for three years.') {
            blocked = 'This would leave a duration without an event. Choose another detail to remove.';
          } else if (unit === 'action' && text === 'I worked.' ||
                     unit === 'location' && text === 'I was in Montreal.') {
            hit = text;
            replace = '';
          }
          const start = text.indexOf(hit);
          if (start < 0) continue;
          const remove = part.wholeLine ? text : hit;
          const editStart = part.wholeLine ? 0 : start;
          result.push({ ...part, hit, unit, replace, blocked, start, end: start + hit.length,
            editStart, editEnd: editStart + remove.length });
        }
      }
      return result;
    }

    function clearSelection() {
      selection = null;
      touched = null;
      manual = new Map();
    }

    function reset() {
      if (gesture) finishPointer();
      lines = new Map(documents[documentId].lines.filter(([id]) => id !== 'returns' || ambiguous));
      history = [];
      clearSelection();
      receipt = '';
      render();
    }

    function targetLabel(unit) {
      return unit === 'literal' ? 'Just the word “' + touched.hit + '”' : units[unit].name;
    }

    function pickUnit(unit) {
      const id = touched.id;
      const parts = unit === 'literal'
        ? [{ ...touched, unit, editStart: touched.start, editEnd: touched.end, replace: '', blocked: '' }]
        : activeUnits().filter(part => part.unit === unit);
      const local = parts.find(part => part.id === id);
      if (!local) return;
      const ordered = [local, ...parts.filter(part => part !== local)
        .sort((a, b) => Number(!!a.uncertain) - Number(!!b.uncertain))];
      selection = { unit, parts: ordered, shown: 1, chosen: new Set(local.blocked ? [] : [local.id]) };
      receipt = '';
    }

    function targetChoices() {
      if (!touched) return [];
      if (touched.id !== 'offer' || !['price', 'service'].includes(touched.unit)) return [touched.unit];
      const other = touched.unit === 'price' ? 'service' : 'price';
      const choices = [touched.unit];
      if (activeUnits().some(part => part.id === touched.id && part.unit === other)) choices.push(other);
      choices.push('literal');
      return choices;
    }

    function touchTarget(unit, id) {
      touched = activeUnits().find(part => part.unit === unit && part.id === id);
      selection = null;
      receipt = '';
      if (touched && mode === 'eraser') pickUnit(unit);
    }

    function more(all = false) {
      if (!selection) return;
      const end = all ? selection.parts.length : Math.min(selection.shown + 1, selection.parts.length);
      while (selection.shown < end) {
        const part = selection.parts[selection.shown++];
        if (!part.uncertain) selection.chosen.add(part.id);
      }
      render();
    }

    function togglePart(id) {
      if (selection.chosen.has(id)) selection.chosen.delete(id);
      else selection.chosen.add(id);
      render();
    }

    function wordKey(id, start) { return id + '-' + start; }
    function wordRanges(text) {
      return Array.from(text.matchAll(wordPattern), match => ({
        start: match.index, end: match.index + match[0].length
      }));
    }

    function callout(part) {
      const chosen = selection.chosen.has(part.id);
      const hint = part.uncertain ? 'Possible link' : 'Related claim';
      return '<button type="button" class="eh-callout' + (part.uncertain ? ' is-uncertain' : '') +
        '" data-toggle-id="' + part.id + '" aria-pressed="' + chosen + '">' + hint + ' · ' +
        (chosen ? 'remove' : 'keep') + '</button>';
    }

    function renderLine(id, text, targets) {
      const shown = selection?.parts.slice(0, selection.shown).find(part => part.id === id);
      const words = mode === 'manual' ? wordRanges(text) : [];
      const stops = new Set([0, text.length]);
      for (const range of [...targets, ...words]) { stops.add(range.start); stops.add(range.end); }
      if (shown) { stops.add(shown.editStart); stops.add(shown.editEnd); }
      const points = [...stops].sort((a, b) => a-b);
      const focusables = new Set();
      let body = '';
      for (let i = 0; i < points.length - 1; i++) {
        const start = points[i], end = points[i + 1];
        const value = escape(text.slice(start, end));
        const word = words.find(item => item.start === start);
        const target = targets.find(item => !item.relatedOnly && item.start <= start && item.end >= end);
        const withinEdit = shown && start >= shown.editStart && end <= shown.editEnd;
        const local = shown && shown === selection.parts[0];
        const chosen = shown && selection.chosen.has(id);
        let action = '', classes = 'eh-piece', label = '', key = '';
        if (mode === 'manual' && word) {
          key = wordKey(id, start);
          action = 'data-eh-word="' + key + '" data-line="' + id + '" data-start="' + start + '"';
          classes += manual.has(key) ? ' eh-delete' : ' eh-word';
          label = (manual.has(key) ? 'Keep ' : 'Delete ') + text.slice(start, end);
        } else if (mode !== 'manual' && target) {
          key = target.unit + target.id;
          action = 'data-unit="' + target.unit + '" data-line="' + id + '"';
          label = 'Preview ' + units[target.unit].name;
          classes += ' eh-touch';
          if (!selection && ((['price', 'service'].includes(target.unit) && target.id === 'offer') || target.unit === 'location'))
            classes += ' eh-seed';
        }
        if (withinEdit) {
          classes += chosen ? ' eh-delete' : ' eh-keep';
          if (shown.uncertain) classes += ' eh-maybe';
          if (!local) {
            action += ' data-toggle-id="' + id + '"';
            label = (chosen ? 'Keep ' : 'Remove ') + text;
            key = 'review-' + id;
          }
        }
        if (action) {
          const tab = focusables.has(key) ? '-1' : '0';
          focusables.add(key);
          body += '<span class="' + classes + '" role="button" tabindex="' + tab + '" aria-label="' +
            escape(label) + '" ' + action + '>' + value + '</span>';
        } else body += withinEdit ? '<span class="' + classes + '">' + value + '</span>' : value;
        if (withinEdit && chosen && shown.replace && end === shown.editEnd)
          body += ' <ins class="eh-insert">' + escape(shown.replace) + '</ins>';
      }
      if (shown && shown !== selection.parts[0]) body += ' ' + callout(shown);
      return '<p class="eh-line" data-eh-line="' + id + '">' + body + '</p>';
    }

    function render() {
      const focused = root.contains(document.activeElement) ? document.activeElement : null;
      const focusedIntent = focused?.dataset.intent;
      const focusIdentity = focused && content.contains(focused) ? {
        unit: focused.dataset.unit, id: focused.dataset.line, toggle: focused.dataset.toggleId,
        word: focused.dataset.ehWord
      } : null;
      root.dataset.method = mode;
      root.querySelectorAll('[data-eh-mode]').forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.ehMode === mode));
      });
      $('.eh-title').textContent = documentId === 'product' ? 'Shipping policy' : 'Profile excerpt';
      $('.eh-variant').hidden = documentId !== 'product';
      const available = activeUnits();
      const choices = targetChoices();
      const showChoices = !!touched && (mode === 'menu' || choices.length > 1);
      $('.eh-intents').hidden = !showChoices;
      if (showChoices) {
        $('.eh-intent-question').textContent = mode === 'menu' ? 'What should the menu remove?' : 'Removal target';
        $('.eh-intent-options').innerHTML = choices.map(unit =>
          '<button type="button" data-intent="' + unit + '" aria-pressed="' +
          (selection?.unit === unit) + '">' + escape(targetLabel(unit)) + '</button>'
        ).join('');
        if (focusedIntent) $('.eh-intent-options [data-intent="' + focusedIntent + '"]')?.focus({preventScroll:true});
      }
      content.innerHTML = [...lines].filter(([, text]) => text).map(([id, text]) =>
        renderLine(id, text, mode === 'manual' ? [] : available.filter(part => part.id === id))
      ).join('') || '<p class="eh-empty">The document is empty.</p>';
      if (focusIdentity) {
        const f = focusIdentity;
        const selector = f.word ? '[data-eh-word="' + f.word + '"]' : f.toggle ?
          '[data-toggle-id="' + f.toggle + '"]' : f.unit ? '[data-unit="' + f.unit + '"][data-line="' + f.id + '"]' : '';
        if (selector) content.querySelector(selector)?.focus({preventScroll:true});
      }
      const count = mode === 'manual' ? manual.size : selection?.chosen.size || 0;
      const canExpand = !!selection && selection.shown < selection.parts.length;
      const hasReview = mode === 'manual' ? manual.size > 0 : !!selection;
      next.hidden = !canExpand;
      next.textContent = mode === 'menu' ? 'Find related claims' : 'Expand scope';
      apply.hidden = !hasReview;
      apply.disabled = !count;
      apply.textContent = mode === 'manual' ? 'Delete ' + count + (count === 1 ? ' word' : ' words') : 'Apply edit';
      undo.hidden = !history.length;
      const stage = $('.eh-stage'), summary = $('.eh-summary'), instruction = $('.eh-instruction');
      const seed = documentId === 'product' ? 'free' : 'in Montreal';
      const seedAvailable = available.some(p => p.hit === seed);
      const availableText = [...lines.values()].some(Boolean);
      if (mode === 'manual') {
        instruction.textContent = 'Tap individual words to mark them for deletion. Tap again to keep them.';
        stage.textContent = count ? 'Literal preview' : receipt;
        summary.textContent = count ? count + (count === 1 ? ' word marked.' : ' words marked.') : '';
      } else if (selection) {
        const related = selection.shown - 1;
        stage.textContent = targetLabel(selection.unit);
        summary.textContent = related ? 'Local edit + ' + related + (related === 1 ? ' related claim.' : ' related claims.') :
          'Local edit preview.';
        if (selection.unit === 'literal') {
          instruction.textContent = 'Only the marked word will be deleted. The rest of the wording stays as written.';
        } else if (selection.parts[0].blocked) {
          summary.textContent = 'Choose another target.';
          instruction.textContent = selection.parts[0].blocked;
        } else if (canExpand) instruction.textContent = mode === 'menu' ? 'Choose “Find related claims” to see the rest of the document.' :
          'Rub back across the phrase to reveal the next claim, or tap “Expand scope”.';
        else if (related) instruction.textContent = 'Tap a marked claim to keep or remove it. Apply when the preview looks right.';
        else instruction.textContent = 'Check the marked words. Touch another phrase to change the target, or apply this edit.';
      } else {
        if (mode === 'menu') {
          instruction.textContent = touched ? 'Choose a target above to preview the edit.' :
            'Tap a word, then choose a removal target from the menu. Use “Find related claims” to widen the edit.';
        } else if (documentId === 'product' && seedAvailable && available.some(part => part.unit === 'service' && part.id === 'offer')) {
          instruction.textContent = 'Start on “free” for the price promise or “delivery” for the service. Rub back and forth to widen the edit.';
        } else {
          instruction.textContent = seedAvailable ? 'Rub “' + seed + '” back and forth, or tap it to preview.' :
            'Rub or tap another phrase to preview an edit.';
        }
        stage.textContent = receipt;
        summary.textContent = '';
      }
      if (!availableText) instruction.textContent = 'Undo to bring the text back.';
      else if (mode !== 'manual' && !available.length) instruction.textContent = 'Undo or reset to try another edit.';
      $('.eh-review').hidden = !hasReview && !history.length;
    }

    function applyEdit() {
      const edits = mode === 'manual' ? [...manual.values()] :
        (selection?.parts.slice(0, selection.shown) || []).filter(p => selection.chosen.has(p.id))
          .map(p => ({ id: p.id, start: p.editStart, end: p.editEnd, replacement: p.replace || '' }));
      if (!edits.length) return;
      if (gesture) finishPointer();
      history.push(new Map(lines));
      for (const [id, original] of lines) {
        let result = original;
        for (const edit of edits.filter(p => p.id === id).sort((a, b) => b.start - a.start))
          result = result.slice(0, edit.start) + (edit.replacement || '') + result.slice(edit.end);
        result = result.replace(/\s+([.,!?])/g, '$1').replace(/\s{2,}/g, ' ').trim();
        lines.set(id, /^[.,!?\s]*$/.test(result) ? '' : result);
      }
      receipt = mode === 'manual' ? 'Word deletion applied' : targetLabel(selection.unit) + ' · edit applied';
      clearSelection();
      render();
      undo.focus({preventScroll:true});
    }

    function activate(item) {
      if (!item) return;
      const d = item.dataset;
      if (d.toggleId && selection) { togglePart(d.toggleId); return; }
      if (mode === 'manual' && d.ehWord) {
        if (manual.has(d.ehWord)) manual.delete(d.ehWord);
        else {
          const start = Number(d.start);
          const word = wordRanges(lines.get(d.line)).find(w => w.start === start);
          if (word) manual.set(d.ehWord, { id: d.line, ...word });
        }
      } else if (d.unit && mode !== 'manual') touchTarget(d.unit, d.line);
      receipt = '';
      render();
    }

    function trace(event) {
      const rect = surface.getBoundingClientRect();
      const x = event.clientX - rect.left, y = event.clientY - rect.top;
      const finger = $('.eh-finger'), trail = $('.eh-trail');
      finger.hidden = false;
      finger.style.left = x + 'px'; finger.style.top = y + 'px';
      const fromX = gesture.startX - rect.left, fromY = gesture.startY - rect.top;
      trail.hidden = false;
      trail.style.left = fromX + 'px'; trail.style.top = fromY + 'px';
      trail.style.width = Math.hypot(x - fromX, y - fromY) + 'px';
      trail.style.transform = 'rotate(' + Math.atan2(y - fromY, x - fromX) + 'rad)';
    }

    function finishPointer() {
      const previous = gesture;
      gesture = null;
      if (previous && surface.hasPointerCapture(previous.pointerId))
        surface.releasePointerCapture(previous.pointerId);
      $('.eh-finger').hidden = true; $('.eh-trail').hidden = true;
    }
    const interactive = '[data-eh-word], [data-unit], [data-toggle-id]';
    surface.addEventListener('pointerdown', event => {
      const item = event.target.closest(interactive);
      if (!item || gesture || event.button !== 0) return;
      gesture = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
        extreme: event.clientX, dir: 0, moved: false, item, unit: item.dataset.unit, line: item.dataset.line };
      surface.setPointerCapture(event.pointerId);
      if (mode === 'eraser') trace(event);
    });
    surface.addEventListener('pointermove', event => {
      if (!gesture || gesture.pointerId !== event.pointerId || mode !== 'eraser' || !gesture.unit) return;
      const g = gesture;
      trace(event);
      const delta = event.clientX - g.extreme;
      if (g.dir === 0) {
        if (Math.abs(delta) < 13) return;
        g.dir = Math.sign(delta); g.extreme = event.clientX; g.moved = true;
        if (selection && touched.unit === g.unit && touched.id === g.line) more();
        else { touchTarget(g.unit, g.line); render(); }
      } else if (delta * g.dir > 0) g.extreme = event.clientX;
      else if (Math.abs(delta) >= 16) {
        g.dir *= -1; g.extreme = event.clientX; more();
      }
    });
    surface.addEventListener('pointerup', event => {
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      const g = gesture;
      const tap = !g.moved && Math.hypot(event.clientX - g.startX, event.clientY - g.startY) <= 12;
      lastPointerUp = performance.now();
      finishPointer();
      if (tap) activate(g.item);
    });
    for (const name of ['pointercancel','lostpointercapture'])
      surface.addEventListener(name, event => { if (gesture?.pointerId === event.pointerId) finishPointer(); });
    surface.addEventListener('click', event => {
      if (event.detail === 0 || performance.now() - lastPointerUp > 500)
        activate(event.target.closest(interactive));
    });
    surface.addEventListener('keydown', event => {
      if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('span[role="button"]')) {
        event.preventDefault(); activate(event.target);
      }
    });
    surface.addEventListener('contextmenu', event => {
      if (event.target.closest(interactive)) event.preventDefault();
    });
    root.querySelectorAll('[data-eh-mode]').forEach(button => button.addEventListener('click', () => {
      if (mode !== button.dataset.ehMode) { mode = button.dataset.ehMode; reset(); }
    }));
    $('[data-eh-example]').addEventListener('change', event => { documentId = event.target.value; reset(); });
    $('[data-eh-variant]').addEventListener('change', event => { ambiguous = event.target.checked; reset(); });
    $('[data-eh-reset]').addEventListener('click', reset);
    $('.eh-intent-options').addEventListener('click', event => {
      const button = event.target.closest('button[data-intent]');
      if (!button || !touched) return;
      pickUnit(button.dataset.intent);
      render();
    });
    next.addEventListener('click', () => {
      more(mode === 'menu');
      if (next.hidden) apply.focus({preventScroll:true});
    });
    apply.addEventListener('click', applyEdit);
    undo.addEventListener('click', () => {
      if (!history.length) return;
      lines = history.pop(); clearSelection(); receipt = 'Edit undone'; render();
      if (undo.hidden) content.querySelector('[role="button"]')?.focus({preventScroll:true});
    });
    reset();
  };
})();
