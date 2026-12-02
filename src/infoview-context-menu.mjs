const SURFACE_SELECTOR = '#infoview, .tooltip:has(> .tooltip-content)';
const NAVIGATION_ENTRIES = new Set([
  'goToDefinition',
  'goToPinnedLocation',
  'goToMessageLocation',
  'showTraceSearch',
]);

const MENU_GROUPS = [
  [
    ['interactiveCodeTagId', 'goToDefinition', 'Go to Definition'],
    ['goToPinnedLocationId', 'goToPinnedLocation', 'Go to Pinned Location'],
    [
      'goToMessageLocationId',
      'goToMessageLocation',
      'Go to Source Location of Message',
    ],
    ['hideTraceSearchId', 'hideTraceSearch', 'Hide Search'],
    ['showTraceSearchId', 'showTraceSearch', 'Show Search'],
    ['selectableLocationId', 'select', 'Select'],
    ['unselectableLocationId', 'unselect', 'Unselect'],
    ['selectedLocationsId', 'unselectAll', 'Unselect All'],
  ],
  [
    ['pinId', 'pin', 'Pin State to Top'],
    ['unpinId', 'unpin', 'Unpin State'],
    ['pauseId', 'pause', 'Pause State'],
    ['unpauseId', 'unpause', 'Unpause State'],
    ['refreshId', 'refresh', 'Refresh Paused State'],
    ['pauseAllMessagesId', 'pauseAllMessages', "Pause 'All Messages'"],
    ['unpauseAllMessagesId', 'unpauseAllMessages', "Unpause 'All Messages'"],
    ['copyStateId', 'copyState', 'Copy State'],
    ['copyMessageId', 'copyMessage', 'Copy Message'],
  ],
  [
    [
      'displayTargetBeforeAssumptionsId',
      'displayTargetBeforeAssumptions',
      'Display Target Before Assumptions',
    ],
    [
      'displayAssumptionsBeforeTargetId',
      'displayAssumptionsBeforeTarget',
      'Display Assumptions Before Target',
    ],
    ['hideTypeAssumptionsId', 'hideTypeAssumptions', 'Hide Type Assumptions'],
    ['showTypeAssumptionsId', 'showTypeAssumptions', 'Show Type Assumptions'],
    [
      'hideInstanceAssumptionsId',
      'hideInstanceAssumptions',
      'Hide Instance Assumptions',
    ],
    [
      'showInstanceAssumptionsId',
      'showInstanceAssumptions',
      'Show Instance Assumptions',
    ],
    [
      'hideInaccessibleAssumptionsId',
      'hideInaccessibleAssumptions',
      'Hide Inaccessible Assumptions',
    ],
    [
      'showInaccessibleAssumptionsId',
      'showInaccessibleAssumptions',
      'Show Inaccessible Assumptions',
    ],
    ['hideLetValuesId', 'hideLetValues', 'Hide Let-Values'],
    ['showLetValuesId', 'showLetValues', 'Show Let-Values'],
    ['hideGoalNamesId', 'hideGoalNames', 'Hide Goal Names'],
    ['showGoalNamesId', 'showGoalNames', 'Show Goal Names'],
    ['emphasizeFirstGoalId', 'emphasizeFirstGoal', 'Emphasize First Goal'],
    [
      'deemphasizeFirstGoalId',
      'deemphasizeFirstGoal',
      'De-Emphasize First Goal',
    ],
    [
      'saveSettingsId',
      'saveSettings',
      'Save Current Settings to Default Settings',
    ],
  ],
];

export function collectInfoviewContext(target, root) {
  const ancestors = [];
  for (let node = target; node; node = node.parentElement) {
    ancestors.push(node);
    if (node === root) break;
  }
  const merged = Object.create(null);
  for (let index = ancestors.length - 1; index >= 0; index--) {
    const raw = ancestors[index].getAttribute?.('data-vscode-context');
    if (!raw) continue;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      continue;
    for (const [key, value] of Object.entries(parsed)) {
      if (value === '') delete merged[key];
      else if (typeof value === 'string') merged[key] = value;
    }
  }
  return Object.fromEntries(Object.entries(merged));
}

export function buildInfoviewMenuGroups(context, selectedText = '') {
  const groups = [];
  if (selectedText) {
    groups.push([{ kind: 'copy', label: 'Copy', text: selectedText }]);
  }
  for (const entries of MENU_GROUPS) {
    const items = [];
    for (const [key, entry, label] of entries) {
      const id =
        context && Object.hasOwn(context, key) ? context[key] : undefined;
      if (typeof id === 'string' && id) {
        items.push({ kind: 'infoview', entry, id, label });
      }
    }
    if (items.length) groups.push(items);
  }
  return groups;
}

export function clampMenuPosition(
  clientX,
  clientY,
  menuWidth,
  menuHeight,
  viewportWidth,
  viewportHeight,
  margin = 8,
) {
  const maxLeft = Math.max(margin, viewportWidth - menuWidth - margin);
  const maxTop = Math.max(margin, viewportHeight - menuHeight - margin);
  return {
    left: Math.min(Math.max(margin, Math.round(clientX)), maxLeft),
    top: Math.min(Math.max(margin, Math.round(clientY)), maxTop),
  };
}

function resolveElementTarget(node) {
  if (!node || typeof node !== 'object') return null;
  if (typeof node.closest === 'function') return node;
  return node.parentElement ?? null;
}

function isTextInputNode(node) {
  if (!node || typeof node !== 'object') return false;
  if (
    typeof HTMLInputElement !== 'undefined' &&
    typeof HTMLTextAreaElement !== 'undefined'
  ) {
    return (
      node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement
    );
  }
  const tag = node.tagName?.toUpperCase?.();
  return tag === 'INPUT' || tag === 'TEXTAREA';
}

function nodeInSurface(node) {
  return Boolean(resolveElementTarget(node)?.closest(SURFACE_SELECTOR));
}

function isConnectedRange(range) {
  return Boolean(
    range?.startContainer?.isConnected && range.endContainer?.isConnected,
  );
}

function getInfoviewSelection(win) {
  const selection = win.getSelection?.();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed)
    return null;
  const range = selection.getRangeAt(0);
  if (
    !nodeInSurface(range.startContainer) ||
    !nodeInSurface(range.endContainer)
  ) {
    return null;
  }
  const text = selection.toString();
  if (!text) return null;
  return {
    selection,
    range,
    text,
    isAuto: '_InteractiveCodeTagAutoSelection' in range,
  };
}

function clearAutoSelection(win) {
  const selection = win.getSelection?.();
  if (
    selection &&
    selection.rangeCount > 0 &&
    '_InteractiveCodeTagAutoSelection' in selection.getRangeAt(0)
  ) {
    selection.removeAllRanges();
  }
}

function restoreRange(win, range) {
  if (!isConnectedRange(range)) return false;
  const selection = win.getSelection?.();
  if (!selection) return false;
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

function isFocusableTarget(target, doc) {
  return Boolean(
    target &&
      typeof target.focus === 'function' &&
      target !== doc.body &&
      target !== doc.documentElement &&
      target.isConnected &&
      !target.matches?.(':disabled'),
  );
}

export function bindInfoviewContextMenu(menu, host) {
  const doc = host.document ?? document;
  const win = host.window ?? window;
  let activeLease;
  let restoreFocusTo;
  let preservedRange;
  let preservedSurface;
  let scrollOffsets;

  const buttons = () =>
    Array.from(menu.querySelectorAll('button[role="menuitem"]'));

  function focusSurface(surface) {
    const target = surface?.isConnected ? surface : host.container;
    if (target.tabIndex < 0) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }

  function dismiss({
    restoreFocus = false,
    preserveUserSelection = false,
    keepSelection = false,
  } = {}) {
    if (menu.hidden) {
      if (!keepSelection) clearAutoSelection(win);
      return;
    }
    menu.hidden = true;
    menu.replaceChildren();
    activeLease = undefined;
    const range = isConnectedRange(preservedRange) ? preservedRange : undefined;
    preservedRange = undefined;
    const surface = preservedSurface;
    preservedSurface = undefined;
    scrollOffsets = undefined;
    const target = restoreFocusTo;
    restoreFocusTo = undefined;
    if (!keepSelection) clearAutoSelection(win);
    if (restoreFocus) {
      if (preserveUserSelection && range) {
        focusSurface(surface);
        restoreRange(win, range);
      } else if (isFocusableTarget(target, doc)) {
        target.focus();
        if (preserveUserSelection && range) restoreRange(win, range);
      } else {
        host.focusFallback?.();
        if (preserveUserSelection && range) restoreRange(win, range);
      }
    } else if (preserveUserSelection && range) {
      restoreRange(win, range);
    }
  }

  function invokeItem(item) {
    const lease = activeLease;
    if (!lease?.current()) {
      dismiss();
      return;
    }
    const range = isConnectedRange(preservedRange) ? preservedRange : undefined;
    const surface = preservedSurface;
    const target = restoreFocusTo;
    if (item.kind === 'copy') {
      dismiss({ keepSelection: true });
      try {
        void Promise.resolve(host.copy(item.text)).catch(host.reportError);
      } catch (error) {
        host.reportError(error);
      } finally {
        if (range) {
          focusSurface(surface);
          restoreRange(win, range);
        } else {
          clearAutoSelection(win);
          if (isFocusableTarget(target, doc)) target.focus();
          else host.focusFallback?.();
        }
      }
      return;
    }
    const isNavigation = NAVIGATION_ENTRIES.has(item.entry);
    dismiss({ keepSelection: true });
    try {
      void Promise.resolve(host.dispatch({ entry: item.entry, id: item.id }))
        .then(() => {
          if (range && !isNavigation) restoreRange(win, range);
        })
        .catch((error) => {
          clearAutoSelection(win);
          host.reportError(error);
        });
    } catch (error) {
      clearAutoSelection(win);
      host.reportError(error);
    }
  }

  menu.addEventListener('pointerdown', (event) => {
    event.stopPropagation();
  });
  menu.addEventListener('keydown', (event) => {
    const items = buttons();
    if (!items.length) return;
    const index = items.indexOf(doc.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismiss({ restoreFocus: true, preserveUserSelection: true });
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[index < 0 || index >= items.length - 1 ? 0 : index + 1].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[index <= 0 ? items.length - 1 : index - 1].focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0].focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1].focus();
    } else if ((event.key === 'Enter' || event.key === ' ') && index >= 0) {
      event.preventDefault();
      event.stopPropagation();
      items[index].click();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      dismiss({ restoreFocus: true, preserveUserSelection: true });
    }
  });

  doc.addEventListener(
    'keydown',
    (event) => {
      if (!menu.hidden && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        dismiss({ restoreFocus: true, preserveUserSelection: true });
      }
    },
    { capture: true },
  );
  doc.addEventListener('pointerdown', (event) => {
    if (!menu.hidden && !menu.contains(event.target)) {
      dismiss({ preserveUserSelection: event.button === 2 });
    }
  });
  doc.addEventListener('focusin', (event) => {
    if (!menu.hidden && !menu.contains(event.target)) dismiss();
  });
  win.addEventListener('blur', () => dismiss({ preserveUserSelection: true }));
  win.addEventListener('resize', () =>
    dismiss({ preserveUserSelection: true }),
  );
  doc.addEventListener(
    'scroll',
    (event) => {
      if (menu.hidden) return;
      const target = event.target;
      if (target === menu || menu.contains(target)) return;
      if (
        target === doc ||
        target === doc.documentElement ||
        target === doc.body ||
        nodeInSurface(target)
      ) {
        const previous = scrollOffsets?.get(target);
        if (
          previous &&
          (target.scrollTop ?? 0) === previous[0] &&
          (target.scrollLeft ?? 0) === previous[1]
        ) {
          return;
        }
        dismiss({ preserveUserSelection: true });
      }
    },
    { capture: true, passive: true },
  );

  doc.addEventListener('contextmenu', (event) => {
    const target = resolveElementTarget(event.target);
    if (!target) {
      dismiss();
      return;
    }
    const surface = target.closest(SURFACE_SELECTOR);
    if (!surface) {
      dismiss();
      return;
    }
    const path = event.composedPath?.() ?? [];
    if (path.some(isTextInputNode)) {
      dismiss();
      return;
    }
    const lease = host.captureLease();
    if (!lease) {
      event.preventDefault();
      dismiss();
      return;
    }
    const context = collectInfoviewContext(target, surface);
    const infoSelection = getInfoviewSelection(win);
    const selectedText = infoSelection?.text ?? '';
    const groups = buildInfoviewMenuGroups(context, selectedText);
    if (!groups.length) {
      dismiss();
      return;
    }
    const userRange =
      infoSelection && !infoSelection.isAuto
        ? infoSelection.range.cloneRange()
        : undefined;
    const previousFocus = !menu.hidden ? restoreFocusTo : doc.activeElement;
    event.preventDefault();
    dismiss({ keepSelection: true });
    activeLease = lease;
    restoreFocusTo = previousFocus;
    preservedRange = userRange;
    preservedSurface = surface;
    scrollOffsets = new WeakMap();
    for (let node = target; node; node = node.parentElement) {
      scrollOffsets.set(node, [node.scrollTop ?? 0, node.scrollLeft ?? 0]);
      if (node === surface) break;
    }
    scrollOffsets.set(host.container, [
      host.container.scrollTop ?? 0,
      host.container.scrollLeft ?? 0,
    ]);
    for (const [groupIndex, items] of groups.entries()) {
      if (groupIndex > 0) {
        const divider = doc.createElement('div');
        divider.setAttribute('role', 'separator');
        menu.append(divider);
      }
      for (const item of items) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.setAttribute('role', 'menuitem');
        button.dataset.entry = item.kind === 'copy' ? 'copy' : item.entry;
        button.textContent = item.label;
        button.addEventListener('pointerenter', () => {
          button.focus({ preventScroll: true });
        });
        button.addEventListener('mousedown', (down) => {
          down.preventDefault();
        });
        button.addEventListener('click', () => invokeItem(item));
        menu.append(button);
      }
    }
    menu.style.left = '0px';
    menu.style.top = '0px';
    menu.hidden = false;
    const rect = menu.getBoundingClientRect();
    const { left, top } = clampMenuPosition(
      event.clientX,
      event.clientY,
      rect.width,
      rect.height,
      win.innerWidth,
      win.innerHeight,
    );
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    buttons()[0]?.focus({ preventScroll: true });
  });

  return {
    dismiss: () => dismiss(),
    isOpen: () => !menu.hidden,
  };
}
