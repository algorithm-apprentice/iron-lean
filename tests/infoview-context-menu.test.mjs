import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bindInfoviewContextMenu,
  buildInfoviewMenuGroups,
  clampMenuPosition,
  collectInfoviewContext,
} from '../src/infoview-context-menu.mjs';

function chain(...contexts) {
  let parent = null;
  let current = null;
  for (const raw of contexts) {
    current = {
      parentElement: parent,
      getAttribute: (name) => (name === 'data-vscode-context' ? raw : null),
    };
    parent = current;
  }
  return {
    root: contexts.length ? parentOf(current, contexts.length - 1) : null,
    leaf: current,
  };
}

function parentOf(node, steps) {
  let cursor = node;
  for (let i = 0; i < steps; i++) cursor = cursor.parentElement;
  return cursor;
}

function createFakeEnvironment() {
  const docListeners = new Map();
  const winListeners = new Map();
  let selectionRange = null;
  let selectionText = '';

  const add = (map, type, fn, options) => {
    const capture = typeof options === 'boolean' ? options : !!options?.capture;
    const list = map.get(type) ?? [];
    list.push({ fn, capture });
    map.set(type, list);
  };

  const makeEvent = (type, extra = {}) => {
    const event = {
      type,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
      ...extra,
    };
    return event;
  };

  const doc = {
    body: null,
    documentElement: null,
    activeElement: null,
    addEventListener: (type, fn, options) =>
      add(docListeners, type, fn, options),
    createElement(tagName) {
      return createElement(tagName.toUpperCase());
    },
    dispatch(type, extra = {}, capture = false) {
      const event = makeEvent(type, extra);
      for (const entry of docListeners.get(type) ?? []) {
        if (entry.capture === capture) entry.fn(event);
      }
      return event;
    },
  };

  function createElement(tagName, props = {}) {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName,
      parentElement: null,
      children: [],
      isConnected: true,
      hidden: false,
      disabled: false,
      tabIndex: tagName === 'BUTTON' ? 0 : -1,
      style: {},
      dataset: {},
      textContent: '',
      rect: { width: 200, height: 120 },
      surface: null,
      ...props,
      getAttribute: (name) => attrs.get(name) ?? null,
      setAttribute: (name, value) => attrs.set(name, String(value)),
      append(...nodes) {
        for (const node of nodes) {
          node.parentElement = el;
          el.children.push(node);
        }
      },
      replaceChildren(...nodes) {
        for (const child of el.children) {
          child.parentElement = null;
          child.isConnected = false;
        }
        el.children = [];
        el.append(...nodes);
      },
      contains(target) {
        for (let cur = target; cur; cur = cur.parentElement) {
          if (cur === el) return true;
        }
        return false;
      },
      closest(selector) {
        for (let cur = el; cur; cur = cur.parentElement) {
          if (cur.surface && selector.includes(cur.surface)) return cur;
        }
        return null;
      },
      matches(selector) {
        if (selector === ':disabled') return Boolean(el.disabled);
        return false;
      },
      querySelectorAll(selector) {
        if (selector === 'button[role="menuitem"]') {
          return el.children.filter(
            (child) =>
              child.tagName === 'BUTTON' &&
              child.getAttribute('role') === 'menuitem',
          );
        }
        return [];
      },
      getBoundingClientRect() {
        return typeof el.rect === 'function' ? el.rect() : el.rect;
      },
      focus() {
        doc.activeElement = el;
        // Model WebKit clearing DOM selection when a menu button takes focus.
        if (menu.contains(el)) {
          selectionRange = null;
          selectionText = '';
        }
      },
      addEventListener: (type, fn, options) =>
        add(listeners, type, fn, options),
      dispatch(type, extra = {}) {
        const event = makeEvent(type, { target: el, ...extra });
        for (const entry of listeners.get(type) ?? []) entry.fn(event);
        return event;
      },
      click() {
        return el.dispatch('click');
      },
    };
    return el;
  }

  doc.body = createElement('BODY');
  doc.documentElement = createElement('HTML');
  doc.activeElement = doc.body;

  const menu = createElement('DIV', { hidden: true });
  const container = createElement('DIV', { surface: '#infoview' });
  const tooltip = createElement('DIV', {
    surface: '.tooltip:has(> .tooltip-content)',
  });
  const outside = createElement('DIV');

  const selection = {
    get rangeCount() {
      return selectionRange ? 1 : 0;
    },
    get isCollapsed() {
      return !selectionRange;
    },
    getRangeAt(index) {
      if (index !== 0 || !selectionRange) throw new RangeError();
      return selectionRange;
    },
    removeAllRanges() {
      selectionRange = null;
      selectionText = '';
    },
    addRange(range) {
      selectionRange = range;
      selectionText = range.text ?? '';
    },
    toString() {
      return selectionText;
    },
  };

  const win = {
    innerWidth: 840,
    innerHeight: 600,
    addEventListener: (type, fn, options) =>
      add(winListeners, type, fn, options),
    dispatch(type, extra = {}) {
      const event = makeEvent(type, extra);
      for (const entry of winListeners.get(type) ?? []) entry.fn(event);
      return event;
    },
    getSelection: () => selection,
  };

  function makeRange(startContainer, endContainer, text, auto = false) {
    const range = {
      startContainer,
      endContainer,
      text,
      cloneRange() {
        return makeRange(
          this.startContainer,
          this.endContainer,
          this.text,
          auto,
        );
      },
    };
    if (auto) range._InteractiveCodeTagAutoSelection = {};
    return range;
  }

  function setSelection(startContainer, endContainer, text, auto = false) {
    selection.addRange(makeRange(startContainer, endContainer, text, auto));
  }

  return {
    doc,
    win,
    menu,
    container,
    tooltip,
    outside,
    selection,
    createElement,
    setSelection,
  };
}

test('merges data-vscode-context outer-to-inner, stops at root, clears empty keys, and ignores invalid JSON', () => {
  const outsideRoot = {
    parentElement: null,
    getAttribute: () => JSON.stringify({ pinId: 'outside-must-not-leak' }),
  };
  const { root, leaf } = chain(
    JSON.stringify({
      selectedLocationsId: 'all-1',
      selectableLocationId: 'outer-sel',
      unselectableLocationId: '',
      pinId: 'pin-1',
      ignoredNull: null,
      ignoredNumber: 42,
      __proto__: { polluted: 'no' },
    }),
    'not valid json {',
    JSON.stringify(['array-ignored']),
    JSON.stringify('primitive-ignored'),
    JSON.stringify(null),
    JSON.stringify({
      selectableLocationId: '',
      unselectableLocationId: 'inner-sel',
      interactiveCodeTagId: 'term-1',
    }),
  );
  root.parentElement = outsideRoot;
  const collected = collectInfoviewContext(leaf, root);
  assert.deepEqual(collected, {
    selectedLocationsId: 'all-1',
    pinId: 'pin-1',
    unselectableLocationId: 'inner-sel',
    interactiveCodeTagId: 'term-1',
  });
  assert.equal({}.polluted, undefined);
});

test('maps all 32 pinned ContextMenuEntry keys and labels into ordered groups and includes plain Copy when selected', () => {
  const allKeys = {
    interactiveCodeTagId: '1',
    goToPinnedLocationId: '2',
    goToMessageLocationId: '3',
    hideTraceSearchId: '4',
    showTraceSearchId: '5',
    selectableLocationId: '6',
    unselectableLocationId: '7',
    selectedLocationsId: '8',
    pinId: '9',
    unpinId: '10',
    pauseId: '11',
    unpauseId: '12',
    refreshId: '13',
    pauseAllMessagesId: '14',
    unpauseAllMessagesId: '15',
    copyStateId: '16',
    copyMessageId: '17',
    displayTargetBeforeAssumptionsId: '18',
    displayAssumptionsBeforeTargetId: '19',
    hideTypeAssumptionsId: '20',
    showTypeAssumptionsId: '21',
    hideInstanceAssumptionsId: '22',
    showInstanceAssumptionsId: '23',
    hideInaccessibleAssumptionsId: '24',
    showInaccessibleAssumptionsId: '25',
    hideLetValuesId: '26',
    showLetValuesId: '27',
    hideGoalNamesId: '28',
    showGoalNamesId: '29',
    emphasizeFirstGoalId: '30',
    deemphasizeFirstGoalId: '31',
    saveSettingsId: '32',
    unknownIgnoredKeyId: '99',
  };
  const groups = buildInfoviewMenuGroups(allKeys, 'hp : P');
  assert.equal(groups.length, 4);
  assert.deepEqual(
    groups[0].map((item) => ({
      kind: item.kind,
      label: item.label,
      text: item.text,
    })),
    [{ kind: 'copy', label: 'Copy', text: 'hp : P' }],
  );
  assert.deepEqual(
    groups[1].map((item) => [item.entry, item.id, item.label]),
    [
      ['goToDefinition', '1', 'Go to Definition'],
      ['goToPinnedLocation', '2', 'Go to Pinned Location'],
      ['goToMessageLocation', '3', 'Go to Source Location of Message'],
      ['hideTraceSearch', '4', 'Hide Search'],
      ['showTraceSearch', '5', 'Show Search'],
      ['select', '6', 'Select'],
      ['unselect', '7', 'Unselect'],
      ['unselectAll', '8', 'Unselect All'],
    ],
  );
  assert.deepEqual(
    groups[2].map((item) => [item.entry, item.id, item.label]),
    [
      ['pin', '9', 'Pin State to Top'],
      ['unpin', '10', 'Unpin State'],
      ['pause', '11', 'Pause State'],
      ['unpause', '12', 'Unpause State'],
      ['refresh', '13', 'Refresh Paused State'],
      ['pauseAllMessages', '14', "Pause 'All Messages'"],
      ['unpauseAllMessages', '15', "Unpause 'All Messages'"],
      ['copyState', '16', 'Copy State'],
      ['copyMessage', '17', 'Copy Message'],
    ],
  );
  assert.deepEqual(
    groups[3].map((item) => [item.entry, item.id, item.label]),
    [
      [
        'displayTargetBeforeAssumptions',
        '18',
        'Display Target Before Assumptions',
      ],
      [
        'displayAssumptionsBeforeTarget',
        '19',
        'Display Assumptions Before Target',
      ],
      ['hideTypeAssumptions', '20', 'Hide Type Assumptions'],
      ['showTypeAssumptions', '21', 'Show Type Assumptions'],
      ['hideInstanceAssumptions', '22', 'Hide Instance Assumptions'],
      ['showInstanceAssumptions', '23', 'Show Instance Assumptions'],
      ['hideInaccessibleAssumptions', '24', 'Hide Inaccessible Assumptions'],
      ['showInaccessibleAssumptions', '25', 'Show Inaccessible Assumptions'],
      ['hideLetValues', '26', 'Hide Let-Values'],
      ['showLetValues', '27', 'Show Let-Values'],
      ['hideGoalNames', '28', 'Hide Goal Names'],
      ['showGoalNames', '29', 'Show Goal Names'],
      ['emphasizeFirstGoal', '30', 'Emphasize First Goal'],
      ['deemphasizeFirstGoal', '31', 'De-Emphasize First Goal'],
      ['saveSettings', '32', 'Save Current Settings to Default Settings'],
    ],
  );
  assert.deepEqual(buildInfoviewMenuGroups({}, ''), []);
});

test('clamps context-menu coordinates within compact and undersized viewport margins', () => {
  assert.deepEqual(clampMenuPosition(820, 580, 220, 260, 840, 600), {
    left: 612,
    top: 332,
  });
  assert.deepEqual(clampMenuPosition(-10, -5, 220, 260, 840, 600), {
    left: 8,
    top: 8,
  });
  assert.deepEqual(clampMenuPosition(50, 40, 300, 400, 200, 200), {
    left: 8,
    top: 8,
  });
});

test('normalizes Text-node targets, blocks Shadow DOM inputs, and scopes selection to InfoView surfaces', () => {
  const env = createFakeEnvironment();
  const term = env.createElement('SPAN');
  term.setAttribute(
    'data-vscode-context',
    JSON.stringify({ interactiveCodeTagId: 't1', selectableLocationId: 's1' }),
  );
  env.container.append(term);
  const textNode = { parentElement: term, isConnected: true };

  bindInfoviewContextMenu(env.menu, {
    container: env.container,
    document: env.doc,
    window: env.win,
    captureLease: () => ({ current: () => true }),
    copy: () => Promise.resolve(),
    dispatch: () => Promise.resolve(),
    reportError: () => {},
  });

  // Selection outside InfoView must not be offered as plain Copy.
  env.setSelection(env.outside, env.outside, 'external error text');
  const event = env.doc.dispatch('contextmenu', {
    target: textNode,
    clientX: 120,
    clientY: 80,
    composedPath: () => [textNode, term, env.container],
  });
  assert.equal(event.defaultPrevented, true);
  assert.equal(env.menu.hidden, false);
  assert.deepEqual(
    env.menu
      .querySelectorAll('button[role="menuitem"]')
      .map((b) => b.dataset.entry),
    ['goToDefinition', 'select'],
  );

  // Right-click inside Shadow DOM <input> dismisses and does not prevent default.
  const input = env.createElement('INPUT');
  const inputEvent = env.doc.dispatch('contextmenu', {
    target: env.container,
    clientX: 120,
    clientY: 80,
    composedPath: () => [input, env.container],
  });
  assert.equal(inputEvent.defaultPrevented, false);
  assert.equal(env.menu.hidden, true);
});

test('clears leaked auto-selection and suppresses native menu when lease is unavailable or dispatch fails', async () => {
  const env = createFakeEnvironment();
  const term = env.createElement('SPAN');
  term.setAttribute(
    'data-vscode-context',
    JSON.stringify({ interactiveCodeTagId: 't1' }),
  );
  env.container.append(term);

  let leaseActive = false;
  let dispatchImpl = () => Promise.resolve();
  const errors = [];

  bindInfoviewContextMenu(env.menu, {
    container: env.container,
    document: env.doc,
    window: env.win,
    captureLease: () => (leaseActive ? { current: () => true } : undefined),
    copy: () => Promise.resolve(),
    dispatch: (action) => dispatchImpl(action),
    reportError: (error) => errors.push(error),
  });

  // Auto-selection set by React before document listener runs, while lease is blocked.
  env.setSelection(term, term, 'helperVal', true);
  const blocked = env.doc.dispatch('contextmenu', {
    target: term,
    clientX: 100,
    clientY: 100,
    composedPath: () => [term, env.container],
  });
  assert.equal(blocked.defaultPrevented, true);
  assert.equal(env.menu.hidden, true);
  assert.equal(env.selection.rangeCount, 0);

  // Sync throw and async rejection in host.dispatch both clear auto-selection and report error.
  leaseActive = true;
  env.setSelection(term, term, 'helperVal', true);
  env.doc.dispatch('contextmenu', {
    target: term,
    clientX: 100,
    clientY: 100,
    composedPath: () => [term, env.container],
  });
  // Simulate auto-selection still present at dispatch failure.
  env.setSelection(term, term, 'helperVal', true);
  dispatchImpl = () => {
    throw new Error('sync dispatch failure');
  };
  env.menu
    .querySelectorAll('button[role="menuitem"]')
    .find((b) => b.dataset.entry === 'goToDefinition')
    .click();
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /sync dispatch failure/);
  assert.equal(env.selection.rangeCount, 0);

  env.setSelection(term, term, 'helperVal', true);
  env.doc.dispatch('contextmenu', {
    target: term,
    clientX: 100,
    clientY: 100,
    composedPath: () => [term, env.container],
  });
  env.setSelection(term, term, 'helperVal', true);
  dispatchImpl = () => Promise.reject(new Error('async dispatch failure'));
  env.menu
    .querySelectorAll('button[role="menuitem"]')
    .find((b) => b.dataset.entry === 'goToDefinition')
    .click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(errors.length, 2);
  assert.match(errors[1].message, /async dispatch failure/);
  assert.equal(env.selection.rangeCount, 0);
});

test('preserves real user selection across blur, scroll, Tab, second right-click, Copy, and non-navigating actions', async () => {
  const env = createFakeEnvironment();
  const goal = env.createElement('SPAN');
  goal.setAttribute(
    'data-vscode-context',
    JSON.stringify({ copyStateId: 'cs1', selectableLocationId: 's1' }),
  );
  env.container.append(goal);
  const tooltipScroll = env.createElement('DIV');
  env.tooltip.append(tooltipScroll);

  const copied = [];
  const dispatched = [];
  let fallbackFocused = 0;

  bindInfoviewContextMenu(env.menu, {
    container: env.container,
    document: env.doc,
    window: env.win,
    captureLease: () => ({ current: () => true }),
    copy: (text) => {
      copied.push(text);
      return Promise.resolve();
    },
    dispatch: (action) => {
      dispatched.push(action);
      return Promise.resolve();
    },
    reportError: () => {},
    focusFallback: () => {
      fallbackFocused++;
    },
  });

  // 1. Scroll on .tooltip-content (capture phase) dismisses and restores user selection,
  // while scrolling the menu itself, an unrelated outside container, or a zero-delta WebKit scroll does NOT dismiss.
  env.container.scrollTop = 184;
  env.container.scrollLeft = 0;
  env.setSelection(goal, goal, '1 goal');
  env.doc.dispatch('contextmenu', {
    target: goal,
    clientX: 100,
    clientY: 100,
    composedPath: () => [goal, env.container],
  });
  assert.equal(env.menu.hidden, false);
  env.doc.dispatch('scroll', { target: env.menu }, true);
  assert.equal(env.menu.hidden, false);
  env.doc.dispatch('scroll', { target: env.outside }, true);
  assert.equal(env.menu.hidden, false);
  env.doc.dispatch('scroll', { target: env.container }, true);
  assert.equal(env.menu.hidden, false);
  env.container.scrollTop = 210;
  env.doc.dispatch('scroll', { target: env.container }, true);
  assert.equal(env.menu.hidden, true);
  assert.equal(env.selection.toString(), '1 goal');

  env.doc.dispatch('contextmenu', {
    target: goal,
    clientX: 100,
    clientY: 100,
    composedPath: () => [goal, env.container],
  });
  assert.equal(env.menu.hidden, false);
  env.doc.dispatch('scroll', { target: tooltipScroll }, true);
  assert.equal(env.menu.hidden, true);
  assert.equal(env.selection.toString(), '1 goal');

  // 2. Second right-click (button 2 pointerdown) restores user selection before contextmenu runs.
  env.doc.dispatch('contextmenu', {
    target: goal,
    clientX: 100,
    clientY: 100,
    composedPath: () => [goal, env.container],
  });
  env.doc.dispatch('pointerdown', { target: goal, button: 2 });
  assert.equal(env.menu.hidden, true);
  assert.equal(env.selection.toString(), '1 goal');

  // 3. window.blur and Tab preserve user selection (Tab prevents default).
  env.doc.dispatch('contextmenu', {
    target: goal,
    clientX: 100,
    clientY: 100,
    composedPath: () => [goal, env.container],
  });
  env.win.dispatch('blur');
  assert.equal(env.menu.hidden, true);
  assert.equal(env.selection.toString(), '1 goal');

  env.doc.dispatch('contextmenu', {
    target: goal,
    clientX: 100,
    clientY: 100,
    composedPath: () => [goal, env.container],
  });
  const tabEvent = env.menu.dispatch('keydown', { key: 'Tab' });
  assert.equal(tabEvent.defaultPrevented, true);
  assert.equal(env.menu.hidden, true);
  assert.equal(env.selection.toString(), '1 goal');

  // 4. Non-navigating action (copyState) preserves user selection.
  env.doc.dispatch('contextmenu', {
    target: goal,
    clientX: 100,
    clientY: 100,
    composedPath: () => [goal, env.container],
  });
  env.menu
    .querySelectorAll('button[role="menuitem"]')
    .find((b) => b.dataset.entry === 'copyState')
    .click();
  await Promise.resolve();
  assert.equal(dispatched.length, 1);
  assert.equal(env.selection.toString(), '1 goal');

  // 5. Plain Copy writes text and preserves user selection.
  env.doc.dispatch('contextmenu', {
    target: goal,
    clientX: 100,
    clientY: 100,
    composedPath: () => [goal, env.container],
  });
  env.menu
    .querySelectorAll('button[role="menuitem"]')
    .find((b) => b.dataset.entry === 'copy')
    .click();
  assert.deepEqual(copied, ['1 goal']);
  assert.equal(env.selection.toString(), '1 goal');

  // 6. Detached user-selection range on Escape falls back instead of focusing #infoview.
  env.doc.activeElement = env.doc.documentElement;
  env.doc.dispatch('contextmenu', {
    target: goal,
    clientX: 100,
    clientY: 100,
    composedPath: () => [goal, env.container],
  });
  goal.isConnected = false;
  env.menu.dispatch('keydown', { key: 'Escape' });
  assert.equal(fallbackFocused, 1);
});

test('handles ArrowUp from index -1, Home/End, document Escape, focusin dismissal, pointerdown stop, and layout reset', () => {
  const env = createFakeEnvironment();
  const observedLeftAtMeasure = [];
  env.menu.rect = () => {
    observedLeftAtMeasure.push(env.menu.style.left);
    return { width: 200, height: 120 };
  };
  const term = env.createElement('SPAN');
  term.setAttribute(
    'data-vscode-context',
    JSON.stringify({
      interactiveCodeTagId: 't1',
      selectableLocationId: 's1',
      copyStateId: 'cs1',
    }),
  );
  env.container.append(term);

  let leaseStillValid = true;
  const dispatched = [];
  const priorFocus = env.createElement('BUTTON');
  env.doc.activeElement = priorFocus;

  bindInfoviewContextMenu(env.menu, {
    container: env.container,
    document: env.doc,
    window: env.win,
    captureLease: () => ({ current: () => leaseStillValid }),
    copy: () => Promise.resolve(),
    dispatch: (action) => {
      dispatched.push(action);
      return Promise.resolve();
    },
    reportError: () => {},
  });

  // Open near right edge, then reopen to confirm left/top reset before measurement.
  env.doc.dispatch('contextmenu', {
    target: term,
    clientX: 820,
    clientY: 580,
    composedPath: () => [term, env.container],
  });
  assert.equal(env.menu.style.left, '632px');
  env.doc.dispatch('contextmenu', {
    target: term,
    clientX: 50,
    clientY: 50,
    composedPath: () => [term, env.container],
  });
  assert.deepEqual(observedLeftAtMeasure, ['0px', '0px']);

  // pointerdown on menu stops propagation to prevent tooltip dismissal.
  const menuDown = env.menu.dispatch('pointerdown');
  assert.equal(menuDown.propagationStopped, true);

  // ArrowUp when activeElement is outside items (-1) lands on the LAST item.
  const items = env.menu.querySelectorAll('button[role="menuitem"]');
  env.doc.activeElement = env.menu;
  env.menu.dispatch('keydown', { key: 'ArrowUp' });
  assert.equal(env.doc.activeElement, items.at(-1));
  env.menu.dispatch('keydown', { key: 'Home' });
  assert.equal(env.doc.activeElement, items[0]);
  env.menu.dispatch('keydown', { key: 'End' });
  assert.equal(env.doc.activeElement, items.at(-1));
  env.menu.dispatch('keydown', { key: 'ArrowDown' });
  assert.equal(env.doc.activeElement, items[0]);

  // Document-level Escape closes open menu even if focus left the menu, restoring prior focus.
  env.doc.activeElement = env.doc.body;
  const esc = env.doc.dispatch('keydown', { key: 'Escape' }, true);
  assert.equal(esc.defaultPrevented, true);
  assert.equal(env.menu.hidden, true);
  assert.equal(env.doc.activeElement, priorFocus);

  // focusin outside menu dismisses it.
  env.doc.dispatch('contextmenu', {
    target: term,
    clientX: 50,
    clientY: 50,
    composedPath: () => [term, env.container],
  });
  env.doc.dispatch('focusin', { target: env.outside });
  assert.equal(env.menu.hidden, true);

  // Keyboard Enter and Space activate the focused menu item once.
  env.doc.dispatch('contextmenu', {
    target: term,
    clientX: 50,
    clientY: 50,
    composedPath: () => [term, env.container],
  });
  const enterEvent = env.menu.dispatch('keydown', { key: 'Enter' });
  assert.equal(enterEvent.defaultPrevented, true);
  assert.equal(env.menu.hidden, true);
  assert.equal(dispatched.length, 1);

  env.doc.dispatch('contextmenu', {
    target: term,
    clientX: 50,
    clientY: 50,
    composedPath: () => [term, env.container],
  });
  const spaceEvent = env.menu.dispatch('keydown', { key: ' ' });
  assert.equal(spaceEvent.defaultPrevented, true);
  assert.equal(env.menu.hidden, true);
  assert.equal(dispatched.length, 2);

  // Expired lease blocks dispatch when invoking item.
  env.doc.dispatch('contextmenu', {
    target: term,
    clientX: 50,
    clientY: 50,
    composedPath: () => [term, env.container],
  });
  leaseStillValid = false;
  env.menu.querySelectorAll('button[role="menuitem"]')[0].click();
  assert.equal(env.menu.hidden, true);
  assert.equal(dispatched.length, 2);
});
