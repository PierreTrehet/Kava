// Drive the real extension with Tab, Shift+Tab, Enter, Space and arrows.
// Only the web page and native replies are fixtures. Chromium supplies the
// accessibility tree, keyboard interactions and focus/scroll behaviour.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fakeDesktop } from './chrome-workflows.mjs';

function prepare() {
  const track = window.track;
  window.track = (n, part) => ({
    ...track(n, part),
    title: 'Même titre'
  });
  window.liveChanges = [];
  for (const el of document.querySelectorAll('[role=status]')) {
    const observer = new MutationObserver(() => {
      window.liveChanges.push([el.id, el.textContent]);
    });
    observer.observe(el, {
      childList: true,
      characterData: true,
      subtree: true
    });
  }
}

function useCopies() {
  const track = window.track;
  window.track = (n, part) => ({
    ...track(n, part),
    ...(part === 1 ? { heights: [] } : {}),
    copies: { video: true, audio: false }
  });
}

function focusState() {
  const el = document.activeElement;
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return {
    target: el.id || el.className || el.tagName,
    visible: el === document.body || el.contains(hit),
    outline: getComputedStyle(el).outlineStyle
  };
}

function fontSetting() {
  const probe = document.createElement('span');
  probe.style.fontSize = 'medium';
  document.body.append(probe);
  const size = parseFloat(getComputedStyle(probe).fontSize);
  probe.remove();
  return size;
}

function layout() {
  return Array.from(
    document.querySelectorAll(
      'html, body, header, main, footer, .row, dialog[open], dialog[open] .scroll'
    )
  )
    .filter((el) => el.scrollWidth > el.clientWidth + 1)
    .map((el) => [el.tagName, el.className, el.scrollWidth, el.clientWidth]);
}

export async function testAccessibility({
  page,
  evaluate,
  activateTab,
  press,
  call,
  resize,
  shot,
  until,
  output
}) {
  const wait = (expr) => until(() => evaluate(expr));
  const run = (fn) => evaluate('(' + fn + ')()');
  const failures = [];
  const check = (result, label) => {
    if (!result) failures.push(label);
  };
  const steps = {};
  const snapshot = async (name) => {
    const { nodes } = await call('Accessibility.getFullAXTree');
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    const ax = nodes
      .filter((node) => !node.ignored)
      .map((node) => ({
        role: node.role?.value,
        name: node.name?.value,
        description: node.description?.value,
        value: node.value?.value,
        ...(node.role?.value === 'status'
          ? {
              message: (node.childIds || [])
                .map((id) => byId.get(id)?.name?.value || '')
                .join(' ')
            }
          : {}),
        ...Object.fromEntries(
          (node.properties || [])
            .filter((p) =>
              [
                'live',
                'atomic',
                'checked',
                'focused',
                'disabled',
                'invalid',
                'hasPopup'
              ].includes(p.name)
            )
            .map((p) => [p.name, p.value.value])
        )
      }));
    steps[name] = ax.filter(
      (node) => !['none', 'generic', 'InlineTextBox'].includes(node.role)
    );
    writeFileSync(
      path.join(output, 'accessibility.json'),
      JSON.stringify(steps, null, 2)
    );
    const overflow = await run(layout);
    check(!overflow.length, name + ' overflow: ' + JSON.stringify(overflow));
    return ax;
  };
  const focus = async (selector, back = false) => {
    const trace = [];
    for (let i = 0; i < 45; i++) {
      const state = await run(focusState);
      trace.push(state.target);
      check(
        state.visible,
        'Focus masqué ' + state.target + ' vers ' + selector
      );
      if (i && state.target !== 'BODY')
        check(
          state.outline !== 'none',
          'Contour de focus absent sur ' + state.target
        );
      if (
        await evaluate(
          'document.activeElement===document.querySelector(' +
            JSON.stringify(selector) +
            ')'
        )
      )
        return;
      await press('Tab', 'Tab', 9, back ? 8 : 0);
    }
    assert.fail(
      'Tabulation impossible vers ' + selector + ': ' + trace.join(', ')
    );
  };
  const enter = () => press('Enter', 'Enter', 13);
  const space = () => press(' ', 'Space', 32);
  const choose = () => press('ArrowDown', 'ArrowDown', 40);
  const font = () =>
    evaluate(
      'parseFloat(getComputedStyle(document.querySelector(".row .quality")).fontSize)'
    );
  const live = (ax, pattern) =>
    ax.some(
      (n) =>
        n.role === 'status' &&
        n.live === 'polite' &&
        n.atomic &&
        pattern.test(n.message)
    );
  await page.route('**/*', (r) =>
    r.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<title>Regards croisés</title><main><article><a href="/guide/status/1000"><time>Publication</time></a><video></video><video></video></article></main>'
    })
  );
  await run(fakeDesktop);
  await run(prepare);
  await page.goto('https://x.com/guide/status/1000');
  await activateTab();
  await wait(
    'document.querySelectorAll(".row .format").length===2 && document.querySelector("#media-media1000-2")'
  );
  await call('Emulation.setFocusEmulationEnabled', { enabled: true });
  await call('Accessibility.enable');
  await resize(320, 640);
  const natural = await font();
  const start = await snapshot('start');
  assert.ok(
    start.some(
      (n) =>
        n.role === 'button' &&
        n.hasPopup === 'dialog' &&
        /Profils.*diagnostic/.test(n.name)
    )
  );
  check(
    start.filter(
      (n) => n.role === 'checkbox' && /Même titre.*Nº [12]/.test(n.name)
    ).length === 2,
    'Cases numérotées'
  );
  for (const label of [
    'Format de',
    'Qualité de',
    'Langue de',
    'Aperçu muet de'
  ]) {
    const matches = start.filter(
      (n) =>
        ['button', 'combobox'].includes(n.role) &&
        n.name.startsWith(label) &&
        n.name.includes('Même titre')
    );
    check(
      matches.length === 2 && new Set(matches.map((n) => n.name)).size === 2,
      'Doublons AX ' + label
    );
  }
  await shot('accessibility-320');
  const original = await run(fontSetting);
  const larger = Math.ceil(original * 1.25);
  await call('Page.setFontSizes', { fontSizes: { standard: larger } });
  assert.equal(await run(fontSetting), larger);
  check(
    (await font()) >= natural * 1.25,
    'Agrandissement Chrome sans effet sur les choix ' +
      natural +
      ' → ' +
      (await font())
  );
  const applyStrict = async (prefix) => {
    await evaluate('document.querySelector("#connection").focus()');
    await focus('#options');
    await enter();
    await wait(
      'document.querySelector("#profile").options.length===5 && !document.querySelector("#prefs").disabled'
    );
    await focus('#profile');
    for (let i = 0; i < 3; i++) await choose();
    await wait('document.querySelector("#profile").value==="strict"');
    await focus('#fallback');
    const settings = await snapshot(prefix + 'strict');
    assert.ok(
      settings.some(
        (n) => n.role === 'dialog' && n.name === 'Options de l’envoi'
      )
    );
    check(
      settings.some((n) => n.focused && n.value === 'Me laisser choisir'),
      'Repli accessible'
    );
    await shot('accessibility-' + prefix + 'settings');
    await focus('#apply');
    await enter();
    await wait('!document.querySelector("#settings").open');
    assert.equal(await evaluate('document.activeElement.id'), 'options');
  };
  await applyStrict('');
  await focus('#media-media1000-1');
  await evaluate('window.liveChanges=[]');
  await space();
  check(live(await snapshot('one'), /1 sélectionné/), 'Annonce de 1 sélection');
  await space();
  check(
    live(await snapshot('empty'), /Aucun média sélectionné/),
    'Annonce de désélection'
  );
  await space();
  await focus('#media-media1000-2');
  await space();
  const both = await snapshot('two');
  check(
    live(both, /2 sélectionnés.*1 à corriger/),
    'Annonce de 2 dont un à corriger'
  );
  assert.equal(
    await evaluate('document.querySelector("#download").disabled'),
    true
  );
  check(
    !(await evaluate('window.liveChanges.some(([id])=>id==="info")')),
    'Répétition du décompte de résultats'
  );
  await focus('#recap-open');
  await enter();
  await wait('document.querySelector("#recap").open');
  await focus('#recap-list button');
  const recap = await snapshot('recap');
  assert.ok(
    recap.some((n) => n.role === 'dialog' && n.name === 'Vérifier les choix')
  );
  for (const n of [1, 2])
    check(
      recap.some(
        (node) =>
          node.role === 'button' &&
          node.name.includes('Même titre') &&
          node.name.includes('Nº ' + n)
      ),
      'Récapitulatif Nº ' + n
    );
  await shot('accessibility-recap');
  await enter();
  assert.ok(
    await evaluate(
      'document.activeElement===document.querySelector(".row .quality")'
    )
  );
  const quality = await snapshot('return');
  check(
    quality.some(
      (n) =>
        n.focused &&
        n.invalid === 'true' &&
        /1080p indisponible/.test(n.description)
    ),
    'Retour à la qualité en erreur avec explication'
  );
  check(
    quality.some((n) => n.focused && /choisir/i.test(n.value)),
    'Action de correction explicite'
  );
  await shot('accessibility-return');
  await press('End', 'End', 35);
  const resolved = await snapshot('corrected');
  assert.ok(
    resolved.some(
      (n) =>
        n.focused &&
        n.value === '360p' &&
        n.invalid !== 'true' &&
        /source 360p/.test(n.description)
    )
  );
  assert.ok(
    await evaluate(
      'document.activeElement.value==="360"&&!document.querySelector("#download").disabled'
    )
  );
  await focus('#intent');
  await press('End', 'End', 35);
  assert.equal(
    await evaluate('document.querySelector("#intent").value'),
    'mobile'
  );
  await focus('#download');
  const mobile = await snapshot('mobile');
  check(
    mobile.some(
      (n) =>
        n.focused &&
        n.role === 'button' &&
        /mobile/.test(n.name + ' ' + n.description)
    ),
    'Destination mobile annoncée'
  );
  check(
    !mobile.some((n) => n.role === 'combobox' && n.name.startsWith('Qualité')),
    'Pas de qualité en mode mobile'
  );
  await shot('accessibility-mobile');
  await enter();
  await wait(
    'document.querySelector("#tracking").textContent.includes("En attente du téléphone")&&window.requests.some(r=>r.action==="mobile")'
  );
  assert.deepEqual(
    await evaluate(
      'window.requests.filter(r=>["mobile","queue","save"].includes(r.action))'
    ),
    [
      {
        action: 'mobile',
        items: [1, 2].map((part) => ({
          ticket: 'media1000-' + part,
          target: 'video'
        }))
      }
    ]
  );
  await focus('#revoke', true);
  const sent = await snapshot('sent');
  assert.ok(live(sent, /En attente du téléphone/));
  assert.ok(live(sent, /Aucun média sélectionné/));
  await shot('accessibility-sent');
  await evaluate(
    'window.liveChanges=[];window.baseline=window.requests.filter(r=>r.action==="mobilestatus").length'
  );
  await wait(
    'window.requests.filter(r=>r.action==="mobilestatus").length>window.baseline'
  );
  check(
    !(await evaluate('window.liveChanges.some(([id])=>id==="tracking")')),
    'Répétition du suivi inchangé'
  );
  await enter();
  await wait('window.phone==="revoked"');
  // A source that omits all resolution choices must allow an explicit
  // per-title choice without changing the other track's strict target.
  await resize(320, 568);
  await call('Page.setFontSizes', {
    fontSizes: { standard: Math.ceil(original * 1.5) }
  });
  await run(useCopies);
  await activateTab();
  await wait('document.querySelector(".row .quality")?.options.length===1');
  assert.ok((await font()) >= natural * 1.5);
  await applyStrict('large-');
  await focus('#all');
  await space();
  await focus('#recap-open');
  await enter();
  await focus('#recap-list button');
  await snapshot('large-recap');
  await shot('accessibility-large-recap');
  await enter();
  const unknown = await snapshot('large-return');
  for (const label of ['Lire ma copie', 'Classer la copie', 'Autre version']) {
    const matches = unknown.filter(
      (n) => n.role === 'button' && n.name.startsWith(label)
    );
    check(
      matches.length === 2 && new Set(matches.map((n) => n.name)).size === 2,
      'Copies homonymes ' + label
    );
  }
  check((await run(focusState)).visible, 'Média de retour visible à 150 %');
  await shot('accessibility-large-return');
  check(
    unknown.some(
      (n) => n.focused && n.invalid === 'true' && /choisir/i.test(n.value)
    ),
    'Qualité inconnue modifiable dans le titre'
  );
  await choose();
  check(
    await evaluate(
      'document.querySelector(".row .quality").value==="" && document.querySelector(".row:nth-child(2) .quality").value==="1080" && !document.querySelector("#download").disabled'
    ),
    'Choix explicite de la source disponible sans affecter le second titre'
  );
  check(
    await evaluate(
      'document.activeElement===document.querySelector(".row input")'
    ),
    'Conserver le focus sur le premier titre après correction'
  );
  check((await run(focusState)).visible, 'Focus visible après correction');
  await shot('accessibility-large-source');
  await focus('#download');
  await shot('accessibility-large-send');
  await call('Page.setFontSizes', { fontSizes: { standard: original } });
  await call('Emulation.setFocusEmulationEnabled', { enabled: false });
  await call('Accessibility.disable');
  assert.deepEqual([...new Set(failures)], []);
  console.log(
    'PASS Chromium · 320 px, clavier, arbre accessible, 2 vidéos homonymes, qualité, récapitulatif, mobile simulé'
  );
}
