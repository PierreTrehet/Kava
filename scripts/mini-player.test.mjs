import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  MINI_PLAYER,
  setMiniPlayerWindow,
  startWindowDragging,
  setWindowAlwaysOnTop
} from '../src/lib/tauri.ts';

const permissions = new Set(
  JSON.parse(
    readFileSync(
      new URL('../src-tauri/capabilities/main.json', import.meta.url),
      'utf8'
    )
  ).permissions
);

// Exercise the installed Tauri JS bindings and their serialized commands without
// touching a real desktop window, the user's files or their WebView profile.
function desktop(t, maximized = true) {
  const normal = { width: 1140, height: 760 };
  const position = { x: -1230, y: 80 };
  const state = {
    maximized,
    normal,
    size: maximized ? { width: 1536, height: 900 } : { ...normal },
    position,
    decorations: true,
    scale: 1.5,
    calls: [],
    reject: new Set()
  };
  globalThis.isTauri = true;
  globalThis.window = {
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: 'main' } },
      async invoke(command, args) {
        const { value, label } = JSON.parse(JSON.stringify(args));
        const op = command.replace('plugin:window|', '');
        state.calls.push(op);
        if (command.startsWith('plugin:window|')) {
          assert.equal(label, 'main');
          assert.ok(
            permissions.has('core:window:allow-' + op.replaceAll('_', '-')),
            command + ' not permitted'
          );
        }
        if (state.reject.delete(op)) throw new Error(op);
        switch (op) {
          case 'scale_factor':
            return state.scale;
          case 'is_maximized':
            return state.maximized;
          case 'inner_size':
            return {
              width: state.size.width * state.scale,
              height: state.size.height * state.scale
            };
          case 'outer_position':
            return state.position;
          case 'unmaximize':
            state.maximized = false;
            state.size = { ...normal };
            break;
          case 'maximize':
            state.maximized = true;
            break;
          case 'set_size_constraints':
            state.constraints = value;
            break;
          case 'set_size':
            if (!state.ignore) state.size = value.Logical;
            state.ignore = false;
            break;
          case 'set_position':
            state.position = value.Physical;
            break;
          case 'set_decorations':
            state.decorations = value;
            break;
          case 'set_resizable':
            state.resizable = value;
            break;
          case 'set_always_on_top':
            state.onTop = value;
            break;
          case 'start_resize_dragging':
            state.edge = value;
            break;
          case 'center':
            state.position = { x: 400, y: 390 };
            break;
          case 'window_set_mini_player_chrome':
            state.borderless = args.enabled;
            break;
          case 'set_focus':
          case 'start_dragging':
            break;
          default:
            throw new Error('Unexpected command ' + op);
        }
      }
    }
  };
  t.after(() => {
    delete globalThis.isTauri;
    delete globalThis.window;
  });
  return state;
}

function restored(state, maximized) {
  assert.deepEqual(state.size, state.normal);
  assert.deepEqual(state.position, { x: -1230, y: 80 });
  assert.equal(state.maximized, maximized);
  assert.equal(state.decorations, true);
  assert.equal(state.borderless, false);
  assert.equal(state.resizable, true);
  assert.deepEqual(state.constraints, {
    minWidth: { Logical: 420 },
    minHeight: { Logical: 180 },
    maxHeight: null,
    maxWidth: null
  });
}

test('maximized window restores its logical size and physical position on a second monitor', async (t) => {
  const state = desktop(t);
  assert.ok(await setMiniPlayerWindow(true));
  assert.deepEqual(state.size, {
    width: MINI_PLAYER.width,
    height: MINI_PLAYER.height
  });
  assert.equal(state.maximized, false);
  assert.equal(state.decorations, false);
  assert.deepEqual(state.constraints, {
    minWidth: { Logical: MINI_PLAYER.minWidth },
    maxWidth: { Logical: MINI_PLAYER.maxWidth },
    minHeight: { Logical: MINI_PLAYER.height },
    maxHeight: { Logical: MINI_PLAYER.height }
  });
  assert.ok(await startWindowDragging());
  for (const edge of ['West', 'East']) {
    assert.ok(await startWindowDragging(edge));
    assert.equal(state.edge, edge);
  }
  assert.ok(await setWindowAlwaysOnTop(true));
  assert.equal(state.onTop, true);
  assert.ok(await setWindowAlwaysOnTop(false));
  state.size.width = 576;
  assert.ok(await setMiniPlayerWindow(false));
  restored(state, true);
  assert.ok(await setMiniPlayerWindow(true));
  assert.equal(state.size.width, 576);
  assert.ok(await setMiniPlayerWindow(false));
  restored(state, true);
});

test('rapid clicks serialize one resize per state and leave an unmaximized window intact', async (t) => {
  const state = desktop(t, false);
  const results = await Promise.all(
    [true, true, false, false, true, false].map(setMiniPlayerWindow)
  );
  assert.ok(results.every(Boolean));
  assert.equal(state.calls.filter((op) => op === 'set_size').length, 4);
  restored(state, false);
});

test('optional focus and frame errors do not prevent reducing the window', async (t) => {
  const state = desktop(t);
  t.mock.method(console, 'warn', () => {});
  state.reject = new Set([
    'window_set_mini_player_chrome',
    'set_focus',
    'center'
  ]);
  assert.ok(await setMiniPlayerWindow(true));
  assert.equal(state.size.height, MINI_PLAYER.height);
  assert.ok(await setMiniPlayerWindow(false));
  restored(state, true);
});

test('a rejected or silently ignored resize rolls back and can be retried', async (t) => {
  const state = desktop(t);
  t.mock.method(console, 'error', () => {});
  state.reject.add('set_size');
  assert.equal(await setMiniPlayerWindow(true), false);
  restored(state, true);
  state.ignore = true;
  assert.equal(await setMiniPlayerWindow(true), false);
  restored(state, true);
  assert.ok(await setMiniPlayerWindow(true));
  state.reject.add('set_decorations');
  assert.equal(await setMiniPlayerWindow(false), false);
  assert.equal(state.size.height, MINI_PLAYER.height);
  assert.ok(await setMiniPlayerWindow(false));
  restored(state, true);
});
